import assert from "node:assert/strict";
import { test } from "node:test";
import { operations } from "../src/generated/operations.js";
import { diagnose } from "../src/lib/diagnose.js";
import { readOnlyProof } from "../src/lib/model.js";
import { parseQuestion } from "../src/lib/question.js";
import { readSnapshot } from "../src/lib/read.js";
import { member, OWNER, project, WORKSPACE } from "./lab.js";

const usd = (amount: number) => ({ amount, currency: "USD" });

/**
 * The reads as the developer workspace answered them on 2026-12-19: a project without a rate comes back with
 * { amount: 0 }, the member's own rate is on the workspace membership, and Clockify priced the new billable entry
 * at that rate. `memberRate` is the member's workspace rate now, and
 * `recorded` the rate on the entry.
 */
function workspace(memberRate: number, recorded: number) {
  const user = member(OWNER, "Ann Owner", "Europe/Belgrade");
  const row = project("000000000000000000000a31", "Website", usd(0), [
    { userId: OWNER, hourlyRate: null },
  ]);
  return {
    workspaceId: WORKSPACE,
    workspaces: {
      get: async () => ({
        id: WORKSPACE,
        hourlyRate: usd(0),
        memberships: [
          { userId: OWNER, hourlyRate: usd(memberRate), costRate: null },
        ],
        workspaceSettings: {},
      }),
    },
    users: {
      list: async (request: { status?: string }) =>
        request.status === "INACTIVE" ? [] : [user],
    },
    timeEntries: {
      listForUser: async () => [
        {
          id: "000000000000000000001501",
          description: "Design review",
          userId: OWNER,
          billable: true,
          projectId: row.id,
          hourlyRate: usd(recorded),
          timeInterval: {
            start: "2026-12-05T09:00:00Z",
            end: "2026-12-05T11:00:00Z",
          },
        },
      ],
    },
    projects: { get: async () => row },
  };
}

async function ask(memberRate: number, recorded = 1200) {
  const question = parseQuestion(
    {
      symptom: "Wrong amounts",
      member: "",
      from: "2026-12-05",
      to: "2026-12-05",
    },
    Date.parse("2026-12-19T12:00:00Z"),
  );
  const snapshot = await readSnapshot(
    workspace(memberRate, recorded) as never,
    OWNER,
    question,
  );
  const diagnosis = diagnose(
    snapshot,
    question.symptom,
    readOnlyProof(operations["actions.diagnose"]),
  );
  return { snapshot, diagnosis };
}

test("a project rate of 0 is no rate: new time falls back to the member's workspace rate", async () => {
  const { snapshot, diagnosis } = await ask(1200);
  assert.equal(snapshot.projects[0]?.hourlyRate, null);
  assert.deepEqual(snapshot.fallbackRate, usd(1200));
  assert.ok(
    !diagnosis.findings.some(({ cause }) => cause === "rate-change"),
    diagnosis.answer,
  );
});

test("a changed workspace rate of the member is a rate change", async () => {
  const { diagnosis } = await ask(1500);
  assert.ok(
    diagnosis.findings.some(({ cause }) => cause === "rate-change"),
    diagnosis.answer,
  );
  assert.match(diagnosis.answer, /12\.00 USD\/h.*now 15\.00 USD\/h/s);
});

test("time recorded at 0 is explained with the workspace rate that the member has now", async () => {
  const { diagnosis } = await ask(1200, 0);
  const causes = diagnosis.findings.map(({ cause }) => cause);
  assert.deepEqual(causes, ["no-rate"], diagnosis.answer);
  // 2 h at 12.00.
  assert.match(diagnosis.answer, /now 12\.00 USD\/h.*24\.00 USD/s);
  assert.doesNotMatch((await ask(0, 0)).diagnosis.answer, /USD/);
});
