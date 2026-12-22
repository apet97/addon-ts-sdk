// A hidden test must not judge an add-on by a workspace that Clockify does not have. The entries that a graded add-on
// reads have every key that Clockify returns, a report over them answers, and its tokens claim what Clockify's claim.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { linkedSdk } from "../../scripts/sdk-pin.mjs";
import {
  entry,
  northwind,
  OTHER,
  OWNER,
  WEBSITE,
} from "../grader/fixtures.mjs";
import { openTwin } from "../grader/twin.mjs";

/** Two entries as an owner read them from Clockify: one written without its optional fields, one with all of them. */
const recorded = Object.fromEntries(
  JSON.parse(
    readFileSync(
      join(linkedSdk(), "spec/evidence/recordings/reads-nulls.json"),
      "utf8",
    ),
  )
    .rows.filter((row) => row.case.startsWith("entry.get."))
    .map((row) => [row.case, row.response]),
);
const unset = recorded["entry.get.unset"];
const keys = (row) => Object.keys(row).sort();

const paid = entry({
  project: WEBSITE,
  start: "2026-10-02T08:00:00Z",
  hours: 10,
  billable: true,
  rate: 7500,
  cost: 4000,
});
const unpaid = entry({
  user: OTHER,
  project: WEBSITE,
  start: "2026-11-04T09:00:00Z",
  hours: 5,
  rate: 7500,
});
let twin;
before(async () => {
  twin = await openTwin({
    dir: join(import.meta.dirname, "../grader/stub-addon"),
    currency: "GBP",
    timeZone: "America/New_York",
    seed: { ...northwind, entries: [paid, unpaid] },
  });
});
after(() => twin?.close());

test("a seeded entry has every key of an entry that Clockify returned", () => {
  for (const row of Object.values(recorded))
    assert.deepEqual(
      keys(entry({ start: "2026-11-02T09:00:00Z", hours: 1 })),
      keys(row),
    );
});

test("a rate that does not count is 0, as Clockify returns it", () => {
  const start = "2026-11-02T09:00:00Z";
  const plain = entry({ start, hours: 1 });
  assert.deepEqual(plain.hourlyRate, unset.hourlyRate);
  assert.deepEqual(plain.costRate, unset.costRate);
  // The hourly rate of an entry that is not billable is 0 in every recording, also where its project has a rate.
  assert.equal(unpaid.hourlyRate.amount, 0);
  assert.equal(entry({ start, hours: 1, billable: true }).hourlyRate.amount, 0);
  assert.equal(paid.hourlyRate.amount, 7500);
  assert.equal(paid.costRate.amount, 4000);
});

test("an add-on reads each entry of the workspace as Clockify returns it, in the time zone of its person", async () => {
  // The twin's own two entries too: a report over their day meets them.
  assert.equal(twin.emulator.state.entries.length, 4);
  for (const { id, userId } of twin.emulator.state.entries) {
    const { body } = await twin.user("GET", `{ws}/time-entries/${id}`);
    assert.deepEqual(keys(body), keys(unset));
    assert.deepEqual(keys(body.timeInterval), keys(unset.timeInterval));
    assert.equal(
      body.timeInterval.timeZone,
      userId === OWNER ? "America/New_York" : "UTC",
    );
    assert.equal(body.hourlyRate.currency, "GBP");
    assert.equal(body.costRate.currency, "GBP");
  }
});

test("every report over all entries answers with the money of the seeded ones", async () => {
  const views = {
    detailed: { detailedFilter: { page: 1, pageSize: 50 } },
    summary: { summaryFilter: { groups: ["PROJECT"] } },
  };
  const expected = { EARNED: 75000, COST: 40000, PROFIT: 35000 };
  for (const [view, filter] of Object.entries(views))
    for (const [amountShown, total] of Object.entries(expected)) {
      const reply = await twin.emulator.fetch(
        `${twin.emulator.reportsUrl}/workspaces/${twin.workspaceId}/reports/${view}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            dateRangeStart: "1970-01-01T00:00:00.000Z",
            dateRangeEnd: "2100-01-01T00:00:00.000Z",
            amountShown,
            ...filter,
          }),
        },
      );
      const body = await reply.json();
      assert.equal(reply.status, 200, `${view} ${amountShown}: ${body.reason}`);
      assert.equal(body.totals[0].totalAmount, total, `${view} ${amountShown}`);
    }
});

test("a request of the test itself that the twin refuses is a defect of the benchmark, not of the add-on", async () => {
  await assert.rejects(twin.user("GET", "{ws}/no-such-list"), {
    category: "harness",
  });
});

test("no token names a time zone, and the profile of each viewer does", async (t) => {
  // An add-on that answers with the claims of the token it got. It serves the rest of the stub.
  const dir = mkdtempSync(join(tmpdir(), "bench-claims-"));
  const stub = readFileSync(
    join(import.meta.dirname, "../grader/stub-addon/server.mjs"),
    "utf8",
  );
  const planted = stub.replace(
    "  req.resume();\n",
    `$&  if (url.pathname === "/api/claims")
    return res.end(Buffer.from(req.headers["x-addon-token"].split(".")[1], "base64url"));
`,
  );
  assert.notEqual(planted, stub);
  writeFileSync(join(dir, "server.mjs"), planted);
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ type: "module", scripts: { start: "node server.mjs" } }),
  );
  const claims = await openTwin({ dir, timeZone: "Asia/Tokyo" });
  t.after(() => claims.close());
  const zones = {};
  for (const role of [undefined, "admin", "member"]) {
    // A test that still names a zone must not get it into the token.
    const { body } = await claims.call("/api/claims", {
      role,
      timezone: "Europe/Belgrade",
    });
    assert.equal(typeof body.user, "string");
    assert.equal("timezone" in body, false, `the token of ${role ?? "owner"}`);
    const person = claims.emulator.state.users.find(
      ({ id }) => id === body.user,
    );
    zones[role ?? "owner"] = person.settings.timeZone;
  }
  assert.deepEqual(zones, { owner: "Asia/Tokyo", admin: "UTC", member: "UTC" });
});
