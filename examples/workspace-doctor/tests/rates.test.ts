import assert from "node:assert/strict";
import { test } from "node:test";
import { operations } from "../src/generated/operations.js";
import { diagnose } from "../src/lib/diagnose.js";
import { readOnlyProof } from "../src/lib/model.js";
import { parseQuestion } from "../src/lib/question.js";
import { readSnapshot } from "../src/lib/read.js";
import { member, OWNER, project, WORKSPACE } from "./lab.js";

const usd = (amount: number) => ({ amount, currency: "USD" });

/** An entry of the member from 09:00: how long it took, and its project when it has another one than Website. */
interface Tracked {
  readonly seconds: number;
  readonly projectId?: string | null;
  readonly taskId?: string;
}
const WEBSITE = "000000000000000000000a31";
const HOUR = 3600;

/**
 * The reads as the developer workspace answered them on 2026-12-19: a project without a rate comes back with
 * { amount: 0 }, the member's own rate is on the workspace membership, and Clockify priced the new billable entry
 * at that rate. `memberRate` is the member's workspace rate now, and
 * `recorded` the rate on the entry.
 */
function workspace(
  memberRate: number,
  recorded: number,
  entries: readonly Tracked[],
  { timeZone = "Europe/Belgrade", workspaceSettings = {} } = {},
) {
  const user = member(OWNER, "Ann Owner", timeZone);
  const row = project(WEBSITE, "Website", usd(0), [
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
        workspaceSettings,
      }),
    },
    users: {
      list: async (request: { status?: string }) =>
        request.status === "INACTIVE" ? [] : [user],
    },
    timeEntries: {
      listForUser: async () =>
        entries.map(({ seconds, projectId = WEBSITE, taskId }, index) => ({
          id: `0000000000000000000015${String(index + 1).padStart(2, "0")}`,
          description: "Design review",
          userId: OWNER,
          billable: true,
          projectId,
          taskId: taskId ?? null,
          hourlyRate: usd(recorded),
          timeInterval: {
            start: "2026-12-05T09:00:00Z",
            end: new Date(Date.parse("2026-12-05T09:00:00Z") + seconds * 1000)
              .toISOString()
              .replace(".000", ""),
          },
        })),
    },
    projects: {
      get: async ({ projectId }: { projectId: string }) => ({
        ...row,
        id: projectId,
      }),
    },
  };
}

async function ask(
  memberRate: number,
  recorded = 1200,
  entries: readonly Tracked[] = [{ seconds: 2 * HOUR }],
  workspaceSettings = {},
) {
  const question = parseQuestion({
    symptom: "Wrong amounts",
    member: "",
    from: "2026-12-05",
    to: "2026-12-05",
  });
  const snapshot = await readSnapshot(
    workspace(memberRate, recorded, entries, { workspaceSettings }) as never,
    OWNER,
    question,
    Date.parse("2026-12-19T12:00:00Z"),
  );
  const diagnosis = diagnose(
    snapshot,
    question.symptom,
    readOnlyProof(operations["actions.diagnose"]),
  );
  return { snapshot, diagnosis };
}

test("a question without dates is about the seven days up to the member's today, or up to its last day", async () => {
  for (const [timeZone, now, asked, days] of [
    ["UTC", "2026-12-19T12:00:00Z", {}, ["2026-12-13", "2026-12-19"]],
    // In Auckland it is the next day already, and in Los Angeles it is still the day before.
    [
      "Pacific/Auckland",
      "2026-11-03T22:00:00Z",
      {},
      ["2026-10-29", "2026-11-04"],
    ],
    [
      "America/Los_Angeles",
      "2026-11-04T02:00:00Z",
      {},
      ["2026-10-28", "2026-11-03"],
    ],
    [
      "UTC",
      "2026-12-19T12:00:00Z",
      { to: "2026-12-03" },
      ["2026-11-27", "2026-12-03"],
    ],
  ] as const) {
    const { window } = await readSnapshot(
      workspace(0, 0, [], { timeZone }) as never,
      OWNER,
      parseQuestion(asked),
      Date.parse(now),
    );
    assert.deepEqual([window.from, window.to], days, timeZone);
  }
});

test("with task rates on, the doctor does not know the current rate of time on a task", async () => {
  const onTask = [{ seconds: 2 * HOUR, taskId: "000000000000000000000b01" }];
  const taskRates = { taskRateEnabled: true };
  // The entry has the rate of its task, 120.00, and the member's rate is 80.00. No rate changed.
  const { diagnosis } = await ask(8000, 12000, onTask, taskRates);
  assert.deepEqual(diagnosis.findings, []);
  assert.match(
    diagnosis.answer,
    /Not checked: the current rate of 1 entry on a task, because the workspace has task rates\./,
  );
  const { diagnosis: unset } = await ask(8000, 0, onTask, taskRates);
  assert.match(unset.answer, /does not know the current rate for this work/);
  assert.doesNotMatch(unset.answer, /80\.00/);
  assert.match(unset.answer, /look in Clockify whether the task, the project,/);
  // Time without a task, and a workspace without task rates, still have the member's rate.
  const noTask = [{ seconds: 2 * HOUR }];
  for (const [entries, settings] of [
    [noTask, taskRates],
    [onTask, {}],
  ] as const) {
    const { diagnosis: changed } = await ask(8000, 12000, entries, settings);
    assert.deepEqual(
      changed.findings.map(({ cause }) => cause),
      ["rate-change"],
    );
  }
});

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
  // 2 h at 12.00. It is the only entry, so the answer needs no example.
  assert.match(
    diagnosis.answer,
    /now 12\.00 USD\/h\. Clockify does not reprice.*24\.00 USD/s,
  );
  assert.doesNotMatch((await ask(0, 0)).diagnosis.answer, /USD/);
});

test("the amount of many short entries is rounded once, not entry by entry", async () => {
  // 30 entries of 20 s are 10 minutes. At 33.33 that is 5.555, so 5.56. Each entry alone is 0.185, so 0.19, and 5.70.
  const short = Array.from({ length: 30 }, () => ({ seconds: 20 }));
  const unpriced = await ask(3333, 0, short);
  assert.match(unpriced.diagnosis.answer, /would come to 5\.56 USD\./);
  assert.match(
    unpriced.diagnosis.answer,
    /33\.33 USD\/h, for example on "Design review"\./,
  );
  // Recorded at 12.00 these 10 minutes are 2.00. Each entry alone is 0.0667, so 0.07, and 2.10.
  const changed = await ask(3333, 1200, short);
  assert.match(
    changed.diagnosis.answer,
    /come to 2\.00 USD, not the 5\.56 USD the current rate would give/,
  );
});

test("the doctor asks for a new rate only where it knows that none is set", async () => {
  const none = (await ask(0, 0)).diagnosis.answer;
  assert.match(none, /No rate is set now for this work\..*Set a rate on the/s);
  assert.doesNotMatch(none, /does not know/);
  // The member has a rate, but no recording shows whether it applies to time without a project.
  const free = [{ seconds: HOUR, projectId: null }];
  const unassigned = (await ask(1200, 0, free)).diagnosis.answer;
  assert.match(unassigned, /does not know the current rate for this work\./);
  assert.doesNotMatch(unassigned, /Set a rate|USD|No rate is set/);
  // 27 projects of 1 h. The doctor reads 25 of them: 25 h at 12.00 is 300.00.
  const wide = Array.from({ length: 27 }, (_, index) => ({
    seconds: HOUR,
    projectId: String(index + 1).padStart(24, "0"),
  }));
  const { answer } = (await ask(1200, 0, wide)).diagnosis;
  assert.match(answer, /rate for 25 of them is now 12\.00 USD\/h/);
  assert.match(answer, /would come to 300\.00 USD\./);
  assert.match(answer, /does not know the current rate for 2 of them\./);
  assert.match(answer, /rates on 2 projects beyond the first 25/);
  assert.doesNotMatch(answer, /Set a rate|No rate is set/);
});
