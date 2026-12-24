import assert from "node:assert/strict";
import { test } from "node:test";
import { importSubject } from "../src/lib/rows.js";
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

test("a start whose job is refused says that the import is saved, and the hourly job starts it", async () => {
  let stopping: Promise<void> | undefined;
  let stop = false;
  await using run = await lab({
    // The add-on shuts down while Start reads Clockify, so it takes no new job.
    transport: (clock) => (input, init) => {
      if (stop) stopping ??= run.server.close();
      return clock.fetch(input, init);
    },
  });
  const { csv, names } = csvRows(2);
  await run.post("/actions/read", { csv });
  const { digest } = await run.post("/actions/preview");
  stop = true;
  const started = await run.post("/actions/start", { digest });
  assert.equal(started.status, "refused");
  assert.equal(started.code, "IMPORT_RUNNING");
  assert.equal(
    started.message,
    "The import is saved. If it does not run yet, the add-on starts it by itself within an hour.",
  );
  await stopping;
  await run.boot();
  const migration = await run.migration();
  assert.equal(migration?.status, "importing");
  await run.server.addon.runSchedules();
  assert.equal(
    (await run.settled(importSubject(migration))).status,
    "imported",
  );
  assertEachOnce(run.clock, names);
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

test("an entry that a person edits after its create lost the answer is not written twice", async () => {
  const { csv, names } = csvRows(3);
  const lost = names[1]!;
  const later = (start: string) =>
    new Date(Date.parse(start) + 60_000).toISOString();
  for (const edited of ["description", "start"]) {
    let sends = -1;
    let missing: ReturnType<typeof entriesNamed>[number] | undefined;
    const transport: Transport = (clock) => async (input, init) => {
      const request = new Request(input, init);
      const cut =
        isEntryCreate(request) &&
        (await request.clone().text()).includes(`"${lost}"`);
      const response = await clock.fetch(request);
      if (!cut || ++sends) return response;
      const [entry] = entriesNamed(clock, lost);
      missing = structuredClone(entry);
      const times = entry!.timeInterval as { start: string };
      if (edited === "start") times.start = later(times.start);
      else entry!.description = "Edited";
      throw new TypeError("fetch failed");
    };
    await using run = await lab({ transport });
    const before = run.clock.state.entries.length;
    const stopped = await run.importAll({ csv });
    const start = async () => {
      const { digest } = await run.post("/actions/preview");
      const { subjectId } = await run.post("/actions/start", { digest });
      return run.settled(String(subjectId));
    };
    // The other rows go on. The next start looks again, and sends nothing.
    for (const { stop } of [stopped, await start()]) {
      assert.equal(stop?.code, "ENTRY_EDITED");
      assert.match(stop.message, /^Clockify may have added row c2 /);
      assert.match(
        stop.message,
        /If that entry is other work, leave it and add/,
      );
      assert.equal(run.clock.state.entries.length, before + 3);
    }
    assert.equal(sends, 0);
    const { entries } = run.clock.state;
    if (edited === "start") {
      // It is other work: the person leaves it and adds the missing one, which the import then takes as its own.
      const other = entriesNamed(run.clock, lost)[0]!;
      const { timeInterval } = missing!;
      entries.push({ ...other, id: "0000000000000000000000f1", timeInterval });
      assert.equal((await start()).status, "imported");
      assert.equal(entries.length, before + 4);
      assert.equal((await run.check()).report?.status, "passed");
      continue;
    }
    // The person deletes the entry, so the import can write it.
    entries.splice(
      entries.findIndex(({ description }) => description === "Edited"),
      1,
    );
    assert.equal((await start()).status, "imported");
    assertEachOnce(run.clock, names);
  }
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
