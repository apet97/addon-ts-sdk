import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import type { EmulatorFault } from "@apet97/clockify115-testkit/emulator";
import { PAGE_SIZE } from "../src/lib/rows.js";
import {
  assertEachOnce,
  csv,
  entriesNamed,
  gate,
  isEntryWrite,
  lab,
  LEASE_MS,
  outcomes,
  pause,
  previewed,
  reached,
  stores,
  validRows,
  type Lab,
  type Transport,
} from "./lab.js";

const UNKNOWN_USER =
  "nobody@example.com,,,,Unknown user,2026-12-09T09:00:00Z,,1:00,";
const QUIET_POLLS = 50;
const POLL_MS = 10;

function count(values: Iterable<string>, outcome: string) {
  return [...values].filter((value) => value === outcome).length;
}

async function quiet() {
  for (let poll = 0; poll < QUIET_POLLS; poll++) await delay(POLL_MS);
}

async function assertRemoved(run: Lab) {
  for (const table of [
    "csv_imports",
    "csv_import_rows",
    "clockify_job_subjects",
    "clockify_job_rows",
    "clockify_job_receipts",
  ])
    assert.deepEqual(
      await run.db.run(
        sql(`SELECT * FROM ${table} WHERE workspace_id = ?`, [
          run.clock.workspaceId,
        ]),
      ),
      [],
      table,
    );
}

for (const store of stores) {
  test(`${store}: imports each row once and shows the summary`, async () => {
    await using run = await lab({ store });
    const rows = 2 * PAGE_SIZE + 5;
    const preview = await previewed(
      run,
      csv([...validRows(rows), UNKNOWN_USER]),
    );
    assert.equal((await run.action("/actions/start")).status, "started");
    assert.equal(await run.settled(preview.importId), "completed");
    assertEachOnce(run.clock, rows);
    const stored = await outcomes(run.db, preview.importId);
    assert.equal(count(stored.values(), "created"), rows);
    assert.equal(stored.get(rows + 2), "invalid");
    const page = await run.page();
    assert.match(page, /<textarea[^>]* name="csv"[^>]* required/);
    assert.match(page, /The page cannot open files\./);
    assert.match(page, /The import is complete\./);
    assert.match(page, new RegExp(`${rows} created`));
    assert.match(page, /1 not valid/);
    assert.match(page, /No user has this email or name\./);
    assert.deepEqual(await run.action("/actions/start"), {
      status: "nothing",
      message: "No import waits to start. Preview a file first.",
    });
    assertEachOnce(run.clock, rows);
  });

  test(`${store}: a repeated start request starts one import`, async () => {
    const held = gate(2);
    await using run = await lab({ store, transport: held.transport });
    const preview = await previewed(run, csv(validRows(PAGE_SIZE + 1)));
    assert.equal((await run.action("/actions/start")).status, "started");
    await reached(held.held, "time entry write 2");
    assert.deepEqual(await run.action("/actions/start"), {
      status: "refused",
      reason: "already-running",
      message: "The import runs.",
    });
    held.release("forward");
    assert.equal(await run.settled(preview.importId), "completed");
    assertEachOnce(run.clock, PAGE_SIZE + 1);
  });

  test(`${store}: waits out a 429 and settles 5xx answers without a duplicate`, async () => {
    const rows = 2 * PAGE_SIZE;
    const faults: Record<number, EmulatorFault> = {
      3: {
        kind: "clockify-429",
        retryAfter: 1,
        remaining: 2,
        operation: "timeEntries.createForUser",
      },
      7: {
        kind: "after-write",
        status: 502,
        remaining: 1,
        operation: "timeEntries.createForUser",
      },
      [PAGE_SIZE + 2]: {
        kind: "before-write",
        status: 503,
        remaining: 1,
        operation: "timeEntries.createForUser",
      },
    };
    let writes = 0;
    const faulty: Transport = (clock) => (input, init) => {
      const request = new Request(input, init);
      const fault = isEntryWrite(request) ? faults[++writes] : undefined;
      if (fault) clock.inject(fault);
      return clock.fetch(request);
    };
    await using run = await lab({
      store,
      transport: faulty,
      emulator: { rateLimit: false },
    });
    const preview = await previewed(run, csv(validRows(rows)));
    assert.equal((await run.action("/actions/start")).status, "started");
    assert.equal(await run.settled(preview.importId), "completed");
    assertEachOnce(run.clock, rows);
    const answers = run.clock.requests
      .filter(({ action }) => action === "timeEntries.createForUser")
      .map(({ status }) => String(status));
    assert.equal(count(answers, "429"), 2);
    assert.equal(count(answers, "502"), 1);
    assert.equal(count(answers, "503"), 1);
    assert.equal(
      count((await outcomes(run.db, preview.importId)).values(), "created"),
      rows,
    );
  });

  // AM-4: a 429 does not prove the create was refused. The row is read back and sent again only after its absence is
  // confirmed, at most MAX_SENDS_PER_ROW times. Follow-up: stop the import on a rate limit instead (see changes.md).
  test(`${store}: reads a row back after each 429 and sends it at most 3 times`, async () => {
    let busy = true;
    const throttled: Transport = (clock) => (input, init) => {
      const request = new Request(input, init);
      if (busy && isEntryWrite(request))
        clock.inject({
          kind: "clockify-429",
          retryAfter: 0,
          remaining: 1,
          operation: "timeEntries.createForUser",
        });
      return clock.fetch(request);
    };
    await using run = await lab({
      store,
      transport: throttled,
      emulator: { rateLimit: false },
    });
    const rows = PAGE_SIZE + 5;
    const preview = await previewed(run, csv(validRows(rows)));
    assert.equal((await run.action("/actions/start")).status, "started");
    assert.equal(await run.settled(preview.importId), "completed");
    for (let row = 1; row <= rows; row++)
      assert.equal(entriesNamed(run.clock, `Row ${row}`).length, 0);
    const writes = run.clock.requests.filter(({ action }) => action === "timeEntries.createForUser");
    assert.equal(writes.length, 3 * rows);
    assert.ok(writes.every(({ status }) => status === 429));
    const stored = await outcomes(run.db, preview.importId);
    assert.equal(count(stored.values(), "rejected"), rows);
    busy = false;
  });

  test(`${store}: records a row that Clockify refuses and imports the rest`, async () => {
    await using run = await lab({
      store,
      emulator: { role: "project_manager" },
    });
    const preview = await previewed(run, csv(validRows(6)));
    assert.equal((await run.action("/actions/start")).status, "started");
    assert.equal(await run.settled(preview.importId), "completed");
    const stored = await outcomes(run.db, preview.importId);
    assert.deepEqual(Object.fromEntries(stored), {
      2: "created",
      3: "rejected",
      4: "rejected",
      5: "created",
      6: "rejected",
      7: "rejected",
    });
    assert.equal(entriesNamed(run.clock, "Row 2").length, 0);
    assert.equal(entriesNamed(run.clock, "Row 4").length, 1);
    const page = await run.page();
    assert.match(page, /2 created/);
    assert.match(page, /4 refused/);
    // AM-4: the 403 does not prove the create was refused; the row is rejected after read-backs confirm absence.
    assert.match(
      page,
      /<th scope="row">3<\/th>(?:(?!<\/tr>).)*Clockify did not create the entry in 3 attempts\./,
    );
  });

  test(`${store}: cancellation stops the import after the rows in progress`, async () => {
    const held = gate(3);
    await using run = await lab({ store, transport: held.transport });
    const rows = 2 * PAGE_SIZE + 5;
    const preview = await previewed(run, csv(validRows(rows)));
    assert.equal((await run.action("/actions/start")).status, "started");
    await reached(held.held, "time entry write 3");
    assert.deepEqual(await run.action("/actions/cancel"), {
      status: "cancelled",
      message: "The import stops after the rows in progress.",
    });
    held.release("forward");
    assert.equal(await run.settled(preview.importId), "cancelled");
    const stored = await outcomes(run.db, preview.importId);
    assert.equal(count(stored.values(), "created"), PAGE_SIZE);
    assert.equal(count(stored.values(), "pending"), rows - PAGE_SIZE);
    for (let row = PAGE_SIZE + 1; row <= rows; row++)
      assert.equal(entriesNamed(run.clock, `Row ${row}`).length, 0);
    assert.match(await run.page(), /The import is cancelled\./);
    assert.deepEqual(await run.action("/actions/start"), {
      status: "nothing",
      message: "No import waits to start. Preview a file first.",
    });
  });

  test(`${store}: uninstall during an import stops it and removes its rows`, async () => {
    const held = gate(3);
    await using run = await lab({ store, transport: held.transport });
    const rows = 2 * PAGE_SIZE + 5;
    const preview = await previewed(run, csv(validRows(rows)));
    assert.equal((await run.action("/actions/start")).status, "started");
    await reached(held.held, "time entry write 3");
    let created = 0;
    for (let poll = 0; poll < QUIET_POLLS && created < PAGE_SIZE - 1; poll++) {
      await delay(POLL_MS);
      created = count(
        (await outcomes(run.db, preview.importId)).values(),
        "created",
      );
    }
    assert.equal(created, PAGE_SIZE - 1);
    const deleted = await run.clock.sendLifecycle("DELETED");
    assert.ok(deleted.ok, `${deleted.status} ${await deleted.text()}`);
    held.release("forward");
    await quiet();
    await run.server.close();
    for (let row = PAGE_SIZE + 1; row <= rows; row++)
      assert.equal(entriesNamed(run.clock, `Row ${row}`).length, 0);
    await assertRemoved(run);
  });

  test(`${store}: uninstall between two pages of row claims stops the import there`, async () => {
    const between = pause(
      "SELECT status FROM csv_imports WHERE workspace_id",
      2,
    );
    await using run = await lab({ store, pause: between });
    const writes = () =>
      run.clock.requests.filter(
        ({ action }) => action === "timeEntries.createForUser",
      ).length;
    const rows = 2 * PAGE_SIZE;
    const preview = await previewed(run, csv(validRows(rows)));
    assert.equal((await run.action("/actions/start")).status, "started");
    await reached(between.held, "the status read before page 2");
    assert.equal(
      count((await outcomes(run.db, preview.importId)).values(), "created"),
      PAGE_SIZE,
    );
    assert.equal(
      (
        await run.db.run(
          sql("SELECT row_key FROM clockify_job_rows WHERE workspace_id = ?", [
            run.clock.workspaceId,
          ]),
        )
      ).length,
      PAGE_SIZE,
    );
    assert.equal(writes(), PAGE_SIZE);
    const deleted = await run.clock.sendLifecycle("DELETED");
    assert.ok(deleted.ok, `${deleted.status} ${await deleted.text()}`);
    between.release();
    await quiet();
    await run.server.close();
    assert.equal(writes(), PAGE_SIZE, "No write after the uninstall.");
    for (let row = 1; row <= rows; row++)
      assert.equal(
        entriesNamed(run.clock, `Row ${row}`).length,
        row <= PAGE_SIZE ? 1 : 0,
        `Row ${row}`,
      );
    await assertRemoved(run);
  });

  test(`${store}: a second process takes over after a lost lease`, async () => {
    const held = gate(3);
    await using run = await lab({ store, transport: held.transport });
    const rows = PAGE_SIZE + 5;
    const preview = await previewed(run, csv(validRows(rows)));
    assert.equal((await run.action("/actions/start")).status, "started");
    await reached(held.held, "time entry write 3");
    await run.clock.advance(LEASE_MS + 1);
    held.release("forward");
    const first = run.server;
    await quiet();
    const second = await run.boot();
    const [resume, ...others] = await second.addon.runSchedules();
    assert.deepEqual(others, []);
    assert.ok(resume.job === "resume" && resume.status === "started");
    const completion = await resume.completion;
    assert.deepEqual(completion.status === "succeeded" && completion.result, {
      resumed: preview.importId,
      status: "started",
    });
    assert.equal(await run.settled(preview.importId), "completed");
    assertEachOnce(run.clock, rows);
    await first.close();
  });
}
