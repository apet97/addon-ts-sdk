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
  MEMBER,
  onEachStore,
  outcomes,
  pause,
  previewed,
  reached,
  validRows,
  type Lab,
  type Transport,
} from "./lab.js";

/** addon.deadline: a send claimed before its lease ended has settled this long after the lease end. */
const ATTEMPT_DEADLINE_MS = 15_000;

const UNKNOWN_USER =
  "nobody@example.com,,,,Unknown user,2026-12-09T09:00:00Z,,1:00,";
const QUIET_POLLS = 50;
const POLL_MS = 10;
/** The longest wait for writes that must happen: 10 s. A slow store on a loaded machine needs more than the quiet time. */
const EXPECTED_POLLS = 1_000;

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

onEachStore("an import", (store) => {
  test(`${store}: imports each row once and shows the summary`, async () => {
    const sent: object[] = [];
    await using run = await lab({
      store,
      transport: (clock) => async (input, init) => {
        const request = new Request(input, init);
        if (isEntryWrite(request))
          sent.push((await request.clone().json()) as object);
        return clock.fetch(request);
      },
    });
    const rows = 2 * PAGE_SIZE + 5;
    const preview = await previewed(
      run,
      csv([...validRows(rows), UNKNOWN_USER]),
    );
    const opened = await run.page();
    assert.equal((await run.action("/actions/start")).status, "started");
    assert.equal(await run.settled(preview.importId), "completed");
    assertEachOnce(run.clock, rows);
    // A request names only what its row says: every third row has a tag, the others none.
    assert.equal(
      sent.filter((body) => "tagIds" in body).length,
      Math.floor(rows / 3),
    );
    const stored = await outcomes(run.db, preview.importId);
    assert.equal(count(stored.values(), "created"), rows);
    assert.equal(stored.get(rows + 2), "invalid");
    const page = await run.page();
    assert.match(page, /<input[^>]* name="csv" type="file"[^>]* required/);
    assert.match(page, /Save the file as UTF-8 text\./);
    assert.match(page, /The import is complete\./);
    assert.match(page, new RegExp(`${rows} created`));
    assert.match(page, /1 not valid/);
    assert.match(page, /No user has this email or name\./);
    assert.doesNotMatch(page, /action="\/actions\/(start|cancel)"/);
    assert.deepEqual(await run.action("/actions/start", opened), {
      status: "nothing",
      message: "This import is complete.",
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
      message: "This import runs already.",
    });
    held.release("forward");
    assert.equal(await run.settled(preview.importId), "completed");
    assertEachOnce(run.clock, PAGE_SIZE + 1);
  });

  test(`${store}: sends a create again after Clockify's own 429, once after a 5xx, and leaves a row unresolved until its entry is found`, async () => {
    const rows = 2 * PAGE_SIZE;
    // By row and not by the order of the writes: the rows of a page are sent together, and the database decides which
    // one is first. The emulator gives a fault to the next write, so the transport sends one write after the other.
    const faults = new Map<string, EmulatorFault>([
      [
        "Row 3",
        {
          kind: "clockify-429",
          retryAfter: 1,
          remaining: 1,
          operation: "timeEntries.createForUser",
        },
      ],
      [
        "Row 7",
        {
          kind: "after-write",
          status: 502,
          remaining: 1,
          operation: "timeEntries.createForUser",
        },
      ],
      [
        `Row ${PAGE_SIZE + 2}`,
        {
          kind: "before-write",
          status: 503,
          remaining: 1,
          operation: "timeEntries.createForUser",
        },
      ],
    ]);
    let writes = 0;
    let last: Promise<unknown> = Promise.resolve();
    const faulty: Transport = (clock) => (input, init) => {
      const request = new Request(input, init);
      if (!isEntryWrite(request)) return clock.fetch(request);
      const answer = last.then(async () => {
        // The refused row of the first page is sent again last. While it waits, the time to look for the row with the
        // 502 passes, although nobody has looked yet.
        if (++writes === PAGE_SIZE + 1) await clock.advance(40_000);
        const { description } = (await request.clone().json()) as {
          description: string;
        };
        const fault = faults.get(description);
        if (fault) clock.inject(fault);
        faults.delete(description);
        return clock.fetch(request);
      });
      last = answer.catch(() => undefined);
      return answer;
    };
    await using run = await lab({
      store,
      transport: faulty,
      emulator: { rateLimit: false },
    });
    const preview = await previewed(run, csv(validRows(rows)));
    assert.equal((await run.action("/actions/start")).status, "started");
    // Clockify's own 429 refuses the create before storing it, so runWrite sends it again and it is stored. The
    // 503 arrives before Clockify stores the entry, but does not prove it: that row stays unresolved. The 502
    // arrives after the entry is stored, and the job finds it.
    assert.equal(await run.settled(preview.importId), "failed");
    assert.equal(
      writes,
      rows + 1,
      "Each row is sent once, the refused one twice.",
    );
    let stored = 0;
    for (let row = 1; row <= rows; row++) {
      const found = entriesNamed(run.clock, `Row ${row}`).length;
      assert.ok(found <= 1, `Row ${row}`);
      stored += found;
    }
    assert.equal(stored, rows - 1);
    const answers = run.clock.requests
      .filter(({ action }) => action === "timeEntries.createForUser")
      .map(({ status }) => String(status));
    assert.equal(count(answers, "429"), 1);
    assert.equal(count(answers, "502"), 1);
    assert.equal(count(answers, "503"), 1);
    const shown = (await outcomes(run.db, preview.importId)).values();
    const values = [...shown];
    assert.equal(count(values, "created"), rows - 1);
    assert.equal(count(values, "uncertain"), 1);
    // The first line of the file has the names of the columns, so a row is one line further down.
    assert.match(
      await run.page(),
      new RegExp(`Clockify may have added row ${PAGE_SIZE + 3},`),
    );
    assert.equal((await run.action("/actions/start")).status, "started");
    assert.equal(await run.settled(preview.importId), "failed");
    assert.equal(writes, rows + 1, "Start looks again and sends nothing.");
  });

  test(`${store}: when no row of a page gets an answer, the import stops, Start sends the rows that wait, and a new preview adds the lost ones`, async () => {
    let writes = 0;
    let down = false;
    let up = false;
    const failing: Transport = (clock) => async (input, init) => {
      const request = new Request(input, init);
      if (isEntryWrite(request) && ++writes > PAGE_SIZE && !up) down = true;
      if (down) throw new TypeError("fetch failed");
      return clock.fetch(request);
    };
    await using run = await lab({
      store,
      transport: failing,
      emulator: { rateLimit: false },
    });
    const rows = 4 * PAGE_SIZE;
    const file = csv(validRows(rows));
    const preview = await previewed(run, file);
    assert.equal((await run.action("/actions/start")).status, "started");
    assert.equal(await run.settled(preview.importId), "failed");
    assert.equal(writes, 2 * PAGE_SIZE, "One page went into the outage.");
    const stopped = [...(await outcomes(run.db, preview.importId)).values()];
    assert.equal(count(stopped, "created"), PAGE_SIZE);
    assert.equal(count(stopped, "uncertain"), PAGE_SIZE);
    assert.equal(count(stopped, "pending"), 2 * PAGE_SIZE);
    assert.match(
      await run.page(),
      /Clockify did not answer\. Try again later\./,
    );

    up = true;
    down = false;
    assert.equal((await run.action("/actions/start")).status, "started");
    assert.equal(await run.settled(preview.importId), "failed");
    const resumed = [...(await outcomes(run.db, preview.importId)).values()];
    assert.equal(count(resumed, "created"), 3 * PAGE_SIZE);
    assert.equal(count(resumed, "uncertain"), PAGE_SIZE);
    assert.match(await run.page(), /preview the same file again/);

    const again = await previewed(run, file);
    assert.equal((await run.action("/actions/start")).status, "started");
    assert.equal(await run.settled(again.importId), "completed");
    assertEachOnce(run.clock, rows);
  });

  test(`${store}: Clockify's own 429 on every send stops the import with nothing stored, and a later run sends the row again`, async () => {
    let writes = 0;
    let throttling = true;
    const throttled: Transport = (clock) => (input, init) => {
      const request = new Request(input, init);
      if (isEntryWrite(request)) {
        writes++;
        if (throttling)
          clock.inject({
            kind: "clockify-429",
            retryAfter: 0,
            remaining: 1,
            operation: "timeEntries.createForUser",
          });
      }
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
    assert.equal(await run.settled(preview.importId), "failed");
    // runWrite sent each create of the first page 11 times; every send was refused, so nothing was stored and the
    // run stopped.
    assert.equal(writes, 11 * PAGE_SIZE);
    for (let row = 1; row <= rows; row++)
      assert.equal(entriesNamed(run.clock, `Row ${row}`).length, 0);
    assert.match(await run.page(), /too many requests/i);
    throttling = false;
    assert.equal((await run.action("/actions/start")).status, "started");
    assert.equal(await run.settled(preview.importId), "completed");
    assert.equal(writes, 11 * PAGE_SIZE + rows);
    for (let row = 1; row <= rows; row++)
      assert.equal(entriesNamed(run.clock, `Row ${row}`).length, 1);
  });

  // AM-4: a 403 answer does not prove that Clockify refused the create. The row is sent once, read back and left
  // unresolved while no lookup finds exactly one matching entry; the other rows are imported.
  test(`${store}: sends a row that Clockify answers with 403 once, leaves it unresolved and imports the rest`, async () => {
    // The add-on's token acts as the workspace owner, whom the emulator refuses no entry. So the test answers 403.
    const sent: string[] = [];
    const refusing: Transport = (clock) => async (input, init) => {
      const request = new Request(input, init);
      if (!isEntryWrite(request)) return clock.fetch(request);
      const { description } = (await request.clone().json()) as {
        description: string;
      };
      sent.push(description);
      return request.url.includes(`/${MEMBER.id}/`)
        ? Response.json({ message: "Access is denied" }, { status: 403 })
        : clock.fetch(request);
    };
    await using run = await lab({ store, transport: refusing });
    const preview = await previewed(run, csv(validRows(6)));
    assert.equal((await run.action("/actions/start")).status, "started");
    assert.equal(await run.settled(preview.importId), "failed");
    const stored = await outcomes(run.db, preview.importId);
    assert.deepEqual(Object.fromEntries(stored), {
      2: "created",
      3: "uncertain",
      4: "uncertain",
      5: "created",
      6: "uncertain",
      7: "uncertain",
    });
    assert.deepEqual(
      sent.sort(),
      ["Row 1", "Row 2", "Row 3", "Row 4", "Row 5", "Row 6"],
      "Each row is sent once.",
    );
    assert.equal(entriesNamed(run.clock, "Row 2").length, 0);
    assert.equal(entriesNamed(run.clock, "Row 4").length, 1);
    const page = await run.page();
    assert.match(page, /2 created/);
    assert.match(page, /4 unknown/);
    assert.match(page, /Clockify may have added rows 3, 4, 6, 7/);
    assert.match(page, /It does not send these rows again\./);
  });

  test(`${store}: cancellation stops the import after the rows in progress`, async () => {
    const held = gate(3);
    await using run = await lab({ store, transport: held.transport });
    const rows = 2 * PAGE_SIZE + 5;
    const preview = await previewed(run, csv(validRows(rows)));
    const opened = await run.page();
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
    assert.deepEqual(await run.action("/actions/start", opened), {
      status: "nothing",
      message: "This import is cancelled. Preview the file again to import it.",
    });
  });

  test(`${store}: Start and Cancel act on the file that the page shows`, async () => {
    await using run = await lab({
      store,
      emulator: {
        seed: {
          users: [
            {
              ...MEMBER,
              email: "other@example.com",
              roles: [{ role: "WORKSPACE_ADMIN" }],
              status: "ACTIVE",
            },
          ],
        },
      },
    });
    const checked = await previewed(run, csv(validRows(2)));
    const opened = await run.page();
    // Another admin previews another file while the first page is still open.
    await run.clock.advance(1_000);
    const other = await previewed(run, csv(validRows(5).slice(2)), MEMBER.id);
    assert.deepEqual(await run.action("/actions/start", opened), {
      status: "nothing",
      message: `Nothing was imported. ${MEMBER.name} previewed a newer file, and it replaced this one. This page now shows the newer file.`,
    });
    assert.deepEqual(await run.action("/actions/cancel", opened), {
      status: "nothing",
      message: "This import is not open.",
    });
    assert.match(
      await run.page(),
      new RegExp(`Previewed by ${MEMBER.name}\\.`),
    );
    assert.deepEqual(await run.action("/actions/start"), {
      status: "started",
      importId: other.importId,
    });
    assert.equal(await run.settled(other.importId), "completed");
    assert.equal((await outcomes(run.db, checked.importId)).size, 0);
    for (const row of [1, 2])
      assert.equal(entriesNamed(run.clock, `Row ${row}`).length, 0);
    for (const row of [3, 4, 5])
      assert.equal(entriesNamed(run.clock, `Row ${row}`).length, 1);
  });

  test(`${store}: uninstall during an import stops it and removes its rows`, async () => {
    const held = gate(3);
    await using run = await lab({ store, transport: held.transport });
    const rows = 2 * PAGE_SIZE + 5;
    const preview = await previewed(run, csv(validRows(rows)));
    assert.equal((await run.action("/actions/start")).status, "started");
    await reached(held.held, "time entry write 3");
    let created = 0;
    for (
      let poll = 0;
      poll < EXPECTED_POLLS && created < PAGE_SIZE - 1;
      poll++
    ) {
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

  test(`${store}: directly after Start the page says that the import starts, and asks for no second Start`, async () => {
    const marked = pause("UPDATE csv_imports SET status", 1);
    await using run = await lab({ store, pause: marked });
    const preview = await previewed(run, csv(validRows(1)));
    assert.match(await run.page(), /Press Start to import/);
    assert.equal((await run.action("/actions/start")).status, "started");
    await reached(marked.held, "the write that marks the import as running");
    const page = await run.page();
    assert.match(page, /The import starts\./);
    assert.doesNotMatch(page, /Press Start to import/);
    marked.release();
    assert.equal(await run.settled(preview.importId), "completed");
  });

  test(`${store}: uninstall between two pages of row claims stops the import there`, async () => {
    // Start reads the status once, and the job reads it before each page.
    const between = pause(
      "SELECT status FROM csv_imports WHERE workspace_id",
      3,
    );
    await using run = await lab({ store, pause: between });
    const writes = () =>
      run.clock.requests.filter(
        ({ action }) => action === "timeEntries.createForUser",
      ).length;
    const rows = 2 * PAGE_SIZE;
    const preview = await previewed(run, csv(validRows(rows)));
    assert.equal((await run.action("/actions/start")).status, "started");
    // The job sends one page per second of the emulator's clock.
    const ticking = setInterval(() => void run.clock.advance(500), POLL_MS);
    try {
      await reached(between.held, "the status read before page 2");
    } finally {
      clearInterval(ticking);
    }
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
    // The first process claimed write 3 under its lease, so the new owner reads that row back only
    // after the lease end plus the attempt deadline (15 s), when the forwarded POST has landed.
    await run.clock.advance(ATTEMPT_DEADLINE_MS);
    const second = await run.boot();
    const [resume, ...others] = await second.addon.runSchedules();
    assert.deepEqual(others, []);
    assert.ok(resume?.job === "resume" && resume.status === "started");
    const completion = await resume.completion;
    assert.deepEqual(completion.status === "succeeded" && completion.result, {
      resumed: preview.importId,
      status: "started",
    });
    // A row that the first process marked as sent, but whose send its fence then refused, cannot be told apart from
    // a lost answer. The new owner never sends such a row again: it binds the row's entry if it finds exactly one, and
    // otherwise leaves the row unresolved.
    assert.match(await run.settled(preview.importId), /^(completed|failed)$/);
    const stored = await outcomes(run.db, preview.importId);
    let created = 0;
    for (let row = 1; row <= rows; row++) {
      const found = entriesNamed(run.clock, `Row ${row}`).length;
      assert.ok(found <= 1, `Row ${row}`);
      assert.equal(stored.get(row + 1), found ? "created" : "uncertain");
      created += found;
    }
    assert.equal(
      run.clock.requests.filter(
        ({ action }) => action === "timeEntries.createForUser",
      ).length,
      created,
      "One send for each stored entry.",
    );
    await first.close();
  });
});
