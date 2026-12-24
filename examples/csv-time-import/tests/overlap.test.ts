import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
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
  previewed,
  reached,
  stores,
  validRows,
  type Lab,
  type Reply,
} from "./lab.js";

// A preview says what was in Clockify at that time. In each of these tests the same rows come to Clockify in another way
// between the preview and the import, and Clockify must hold each row once at the end.

const ROWS = 3;
/** Clockify's list shows a new entry this much later. policy.lag.newEntry allows 1 s. */
const LIST_LAG_MS = 900;
const PRESSES = 500;
const POLL_MS = 10;
const HOUR_MS = 3_600_000;

/** Press Start again and again until an import starts. */
async function startSoon(run: Lab): Promise<Reply> {
  for (let press = 0; press < PRESSES; press++) {
    const reply = await run.action("/actions/start");
    if (reply.status !== "refused") return reply;
    await run.clock.advance(100);
    await delay(POLL_MS);
  }
  assert.fail(`No import started after ${PRESSES} presses.`);
}

for (const store of stores)
  test(`${store}: a file that is previewed again while its import runs is not added twice`, async () => {
    const held = gate(ROWS);
    await using run = await lab({
      store,
      transport: held.transport,
      emulator: { visibilityDelayMs: { timeEntries: LIST_LAG_MS } },
    });
    const file = csv(validRows(ROWS));
    const first = await previewed(run, file);
    assert.equal((await run.action("/actions/start")).status, "started");
    await reached(held.held, `time entry write ${ROWS}`);
    await run.clock.advance(100);
    const second = await previewed(run, file);
    assert.ok(second.rows.every(({ outcome }) => outcome === "pending"));
    assert.deepEqual(await run.action("/actions/start"), {
      status: "refused",
      message:
        "An earlier import still runs. Press Start again when it has ended.",
    });
    // The write takes longer than a page may take, so the import ends soon after it.
    await run.clock.advance(5_000);
    held.release("forward");
    assert.deepEqual(await startSoon(run), {
      status: "started",
      importId: second.importId,
    });
    // The import looks at Clockify before the clock moves on.
    await delay(20 * POLL_MS);
    assert.equal(await run.settled(second.importId), "completed");
    assert.equal(await run.settled(first.importId), "completed");
    assertEachOnce(run.clock, ROWS);
    assert.deepEqual(
      [...(await outcomes(run.db, second.importId)).values()],
      Array.from({ length: ROWS }, () => "exists"),
    );
    assert.match(await run.page(), /3 already in Clockify/);
  });

test("a row whose entry was added in Clockify after the preview is not added again", async () => {
  await using run = await lab({ store: "sqlite" });
  const { importId } = await previewed(run, csv(validRows(ROWS)));
  const { backendUrl, workspaceId } = run.clock;
  const added = await run.clock.fetch(
    `${backendUrl}/workspaces/${workspaceId}/time-entries`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        start: "2026-12-01T00:00:00Z",
        end: "2026-12-01T00:45:00Z",
        description: "Row 1",
        billable: false,
      }),
    },
  );
  assert.ok(added.ok, String(added.status));
  await run.clock.advance(24 * HOUR_MS);
  assert.equal((await run.action("/actions/start")).status, "started");
  assert.equal(await run.settled(importId), "completed");
  assertEachOnce(run.clock, ROWS);
  assert.deepEqual(Object.fromEntries(await outcomes(run.db, importId)), {
    2: "exists",
    3: "created",
    4: "created",
  });
});

test("a row whose entry was added with another end after the preview is not added beside it", async () => {
  await using run = await lab({ store: "sqlite" });
  const { importId } = await previewed(run, csv(validRows(ROWS)));
  const { backendUrl, workspaceId } = run.clock;
  const added = await run.clock.fetch(
    `${backendUrl}/workspaces/${workspaceId}/time-entries`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        start: "2026-12-01T00:00:00Z",
        end: "2026-12-01T00:40:00Z",
        description: "Row 1",
        billable: false,
      }),
    },
  );
  assert.ok(added.ok, String(added.status));
  await run.clock.advance(24 * HOUR_MS);
  assert.equal((await run.action("/actions/start")).status, "started");
  assert.equal(await run.settled(importId), "completed");
  assertEachOnce(run.clock, ROWS);
  assert.deepEqual(Object.fromEntries(await outcomes(run.db, importId)), {
    2: "invalid",
    3: "created",
    4: "created",
  });
  assert.match(
    await run.page(),
    /Clockify has this entry with another end: 2026-12-01T00:40:00Z\./,
  );
});

test("an import that failed adds nothing twice when it goes on after a newer import of its file", async () => {
  let refusing = true;
  await using run = await lab({
    store: "sqlite",
    emulator: { rateLimit: false },
    transport: (clock) => async (input, init) => {
      const request = new Request(input, init);
      if (refusing && isEntryWrite(request))
        clock.inject({
          kind: "clockify-429",
          retryAfter: 0,
          remaining: 1,
          operation: "timeEntries.createForUser",
        });
      return clock.fetch(request);
    },
  });
  const file = csv(validRows(ROWS));
  const first = await previewed(run, file);
  assert.equal((await run.action("/actions/start")).status, "started");
  assert.equal(await run.settled(first.importId), "failed");
  refusing = false;
  const second = await previewed(run, file);
  assert.equal((await startSoon(run)).importId, second.importId);
  assert.equal(await run.settled(second.importId), "completed");
  assertEachOnce(run.clock, ROWS);
  assert.equal((await startSoon(run)).importId, first.importId);
  assert.equal(await run.settled(first.importId), "completed");
  assertEachOnce(run.clock, ROWS);
});

test("an import that a stopped process left and a newer import of its file add each row once", async () => {
  const held = gate(3);
  await using run = await lab({ store: "sqlite", transport: held.transport });
  const rows = PAGE_SIZE + 5;
  const file = csv(validRows(rows));
  const first = await previewed(run, file);
  assert.equal((await run.action("/actions/start")).status, "started");
  await reached(held.held, "time entry write 3");
  await run.server.close();
  held.release("forward");
  const next = await run.boot();
  await run.clock.advance(100);
  const second = await previewed(run, file);
  await run.clock.advance(LEASE_MS);
  const starts: Reply[] = [];
  for (let start = 0; start < 2; start++) {
    const reply = await startSoon(run);
    await run.settled(String(reply.importId));
    starts.push(reply);
  }
  await run.clock.advance(HOUR_MS);
  await next.addon.runSchedules();
  await run.settled(first.importId);
  for (let row = 1; row <= rows; row++)
    assert.equal(entriesNamed(run.clock, `Row ${row}`).length, 1, `Row ${row}`);
  // The import that had not ended goes first, so the newer one finds in Clockify what it added.
  assert.deepEqual(starts, [
    {
      status: "earlier",
      importId: first.importId,
      message:
        "An earlier import had not ended, so it runs first. Press Start again when it has ended.",
    },
    { status: "started", importId: second.importId },
  ]);
});
