import assert from "node:assert/strict";
import { test } from "node:test";
import { absent, isEntryCreate } from "./invariants.js";
import {
  assertEachOnce,
  csvRows,
  entriesNamed,
  harvestAccount,
  lab,
  type Transport,
} from "./lab.js";

test("csv: read, preview, start, import and a passing final check", async () => {
  await using run = await lab();
  const { csv, names } = csvRows(6);
  const imported = await run.importAll({ csv });
  assert.equal(imported.status, "imported", JSON.stringify(imported.stop));
  assertEachOnce(run.clock, names);
  const checked = await run.check();
  assert.equal(
    checked.report?.status,
    "passed",
    JSON.stringify(checked.report),
  );
  assert.deepEqual(checked.report.expected, checked.report.actual);
});

test("harvest: the same engine imports a fake Harvest account", async () => {
  const harvest = harvestAccount(6);
  await using run = await lab({ harvest });
  const imported = await run.importAll({
    token: "harvest-token",
    accountId: "42",
  });
  assert.equal(imported.status, "imported", JSON.stringify(imported.stop));
  assertEachOnce(run.clock, harvest.names);
  const checked = await run.check();
  assert.equal(
    checked.report?.status,
    "passed",
    JSON.stringify(checked.report),
  );
});

test("the page's forms, which post each field as a one-item array, read a CSV and save the mapping", async () => {
  await using run = await lab();
  const { csv } = csvRows(2);
  const read = await run.post("/actions/read", {
    csv: [csv],
    timeZone: ["UTC"],
  });
  assert.equal(read.status, "read", JSON.stringify(read));
  assert.equal(read.source, "csv");
  const saved = await run.post("/actions/mapping", {
    migrationId: [read.migrationId],
    mapping: [JSON.stringify(read.mapping)],
  });
  assert.equal(saved.status, "saved", JSON.stringify(saved));
});

test("the mapping is refused once the import started, and when another save came first", async () => {
  await using run = await lab();
  const { csv } = csvRows(2);
  const read = await run.post("/actions/read", { csv });
  const save = (change: object) =>
    run.press("/actions/mapping", undefined, {
      mapping: JSON.stringify({ ...(read.mapping as object), ...change }),
    });
  for (const mapping of ["{", "null", "{}"])
    assert.equal(
      (await run.press("/actions/mapping", undefined, { mapping })).code,
      "MAPPING_INVALID",
      mapping,
    );
  assert.equal((await save({})).status, "saved");
  assert.equal((await save({})).code, "MAPPING_CHANGED");
  const preview = await run.post("/actions/preview");
  await run.settled(
    String(
      (await run.post("/actions/start", { digest: preview.digest })).subjectId,
    ),
  );
  assert.equal((await save({ revision: 1 })).code, "MAPPING_LOCKED");
});

test("a start is refused when the preview is stale", async () => {
  await using run = await lab();
  await run.post("/actions/read", { csv: csvRows(2).csv });
  const preview = await run.post("/actions/preview");
  assert.equal(
    (await run.post("/actions/start", { digest: "another preview" })).code,
    "PLAN_STALE",
  );
  const created = await run.clock.fetch(
    `${run.clock.backendUrl}/workspaces/${run.clock.workspaceId}/projects`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-addon-token": run.clock.authToken,
      },
      body: JSON.stringify({
        name: "Created after the preview",
        isPublic: true,
      }),
    },
  );
  assert.equal(created.status, 201);
  assert.equal(
    (await run.post("/actions/start", { digest: preview.digest })).code,
    "PLAN_STALE",
  );
  const again = await run.post("/actions/preview");
  assert.equal(
    (await run.post("/actions/start", { digest: again.digest })).status,
    "started",
  );
});

test("receipts carry across migrations: a second read writes nothing again, and a changed row is held back", async () => {
  await using run = await lab();
  const { csv, names } = csvRows(4);
  await run.importAll({ csv });
  assert.equal((await run.press("/actions/close")).status, "closed");
  await run.post("/actions/read", {
    csv: csv.replace("Row 2,", "Row 2 changed,"),
  });
  const preview = await run.post("/actions/preview");
  assert.equal(preview.write, 0);
  assert.equal(preview.writtenEarlier, 3);
  assert.equal(preview.changedSinceImport, 1);
  await run.settled(
    String(
      (await run.post("/actions/start", { digest: preview.digest })).subjectId,
    ),
  );
  assertEachOnce(run.clock, names);
});

/** A transport where Clockify refuses the creates of rows with these descriptions with HTTP 400. */
function refusing(names: Set<string>): Transport {
  return (clock) => async (input, init) => {
    const request = new Request(input, init);
    if (
      isEntryCreate(request) &&
      names.has(
        ((await request.clone().json()) as { description?: string })
          .description ?? "",
      )
    )
      return Response.json(
        { code: 501, message: "Entry is locked." },
        { status: 400 },
      );
    return clock.fetch(request);
  };
}

test("a refused row is listed and the import goes on; the final check fails and counts it", async () => {
  await using run = await lab({
    transport: refusing(new Set(["Row 2", "Row 5"])),
  });
  const { csv, names } = csvRows(6);
  const imported = await run.importAll({ csv });
  assert.equal(imported.status, "imported");
  assertEachOnce(
    run.clock,
    names.filter((name) => name !== "Row 2" && name !== "Row 5"),
  );
  const states = [...(await run.receipts()).values()]
    .map((receipt) => receipt.state)
    .sort();
  assert.deepEqual(states, [
    "created",
    "created",
    "created",
    "created",
    "refused",
    "refused",
  ]);
  const checked = await run.check();
  assert.equal(checked.report?.status, "failed");
  assert.equal(checked.report.refused, 2);
  assert.equal(checked.report.compared, 4);
  assert.deepEqual(
    checked.report.issues.map(({ sourceId, field }) => [sourceId, field]),
    [
      ["c5", "refused"],
      ["c2", "refused"],
    ],
  );
});

test("a row that Clockify is known to refuse is not sent, keeps Clockify's reason and does not stop the import", async () => {
  await using run = await lab();
  const { csv, names } = csvRows(6);
  // Row 2 lasts 59 days. Clockify takes at most 999 hours.
  const imported = await run.importAll({
    csv: csv.replace("2026-02-02 01:28", "2026-04-02 01:28"),
  });
  assert.equal(imported.status, "imported");
  assertEachOnce(
    run.clock,
    names.filter((name) => name !== "Row 2"),
  );
  assert.deepEqual(
    [...(await run.receipts()).values()].flatMap((receipt) =>
      receipt.state === "created" ? [] : [receipt.state],
    ),
    ["refused"],
  );
  const checked = await run.check();
  assert.equal(checked.report?.refused, 1);
  assert.match(
    JSON.stringify(checked.report.issues),
    /Time entry cannot have duration more than 999 hours/,
  );
});

test("five refusals in a row stop the import, and those rows are sent again after a continue", async () => {
  // The import writes the rows without a project first (odd rows), then project by project: 2 and 6, then 4 and 8.
  const refused = new Set(["Row 3", "Row 5", "Row 7", "Row 2", "Row 6"]);
  await using run = await lab({ transport: refusing(refused) });
  const { csv, names } = csvRows(8);
  const stopped = await run.importAll({ csv });
  assert.equal(stopped.status, "stopped");
  assert.equal(stopped.stop?.code, "ROW_REJECTED");
  assert.equal(absent(run, names).length, 7, "Only the first row is written.");
  assert.equal(stopped.starts, 1);
  refused.clear();
  const preview = await run.post("/actions/preview");
  const done = await run.settled(
    String(
      (await run.post("/actions/start", { digest: preview.digest })).subjectId,
    ),
  );
  assert.equal(done.status, "imported");
  assert.equal(done.starts, 2);
  assertEachOnce(run.clock, names);
});

test("the final check finds an entry deleted in Clockify, and the next import writes it once again", async () => {
  await using run = await lab();
  const { csv, names } = csvRows(4);
  await run.importAll({ csv });
  const { clock } = run;
  const [third] = entriesNamed(clock, "Row 3");
  const gone = await clock.fetch(
    `${clock.backendUrl}/workspaces/${clock.workspaceId}/time-entries/${third!.id}`,
    { method: "DELETE" },
  );
  assert.equal(gone.status, 204);
  const failed = await run.check();
  assert.equal(failed.report?.status, "failed", JSON.stringify(failed));
  assert.equal(failed.report.missing, 1);
  assert.notDeepEqual(failed.report.expected, failed.report.actual);
  const preview = await run.post("/actions/preview");
  await run.settled(
    String(
      (await run.post("/actions/start", { digest: preview.digest })).subjectId,
    ),
  );
  assertEachOnce(run.clock, names);
  assert.equal((await run.check()).report?.status, "passed");
});

test("uninstall leaves no rows, and the Harvest token is never stored", async () => {
  const harvest = harvestAccount(2);
  await using run = await lab({ harvest });
  await run.importAll({ token: "harvest-token", accountId: "42" });
  const stored =
    JSON.stringify(await run.receipts()) +
    JSON.stringify(await run.migration());
  assert.ok(!stored.includes("harvest-token"));
  assert.ok((await run.clock.sendLifecycle("DELETED")).ok);
  assert.deepEqual(
    await run.server.addon.residualData({
      workspaceId: run.clock.workspaceId,
      addonId: run.clock.addonId,
    }),
    {},
  );
});

test("the page's forms: read and mapping take the browser's one-value arrays", async () => {
  await using run = await lab();
  const { csv } = csvRows(2);
  // The page script sends FormData, so each field arrives as an array of strings.
  const read = await run.post("/actions/read", {
    csv: [csv],
    timeZone: ["UTC"],
  });
  assert.equal(read.status, "read", JSON.stringify(read));
  assert.equal(read.entries, 2);
  const saved = await run.post("/actions/mapping", {
    migrationId: [read.migrationId],
    mapping: [JSON.stringify(read.mapping)],
  });
  assert.equal(saved.status, "saved", JSON.stringify(saved));
});
