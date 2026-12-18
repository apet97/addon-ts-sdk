import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import {
  FIXTURE_ENTRY_ID,
  lab,
  missingSeeded,
  receipts,
  seededLacks,
  stores,
  workspace,
} from "../src/harness.js";

/** A job read without its own maxRetries may repeat five times after a 429 (one budget per call). */
const JOB_READ_REPEATS = 5;

const RETRY_AFTER_S = 1;
const DEFAULT_WAIT_MS = 1_000;

for (const store of stores) {
  describe(`${store}: Clockify 429`, () => {
    test("the backfill waits as long as Clockify asks and completes", async () => {
      await using run = await lab({ store, emulator: workspace() });
      const { clock } = run;
      clock.inject({
        kind: "proxy-429",
        remaining: 1,
        operation: "users.list",
      });
      clock.inject({
        kind: "clockify-429",
        retryAfter: RETRY_AFTER_S,
        remaining: 1,
        operation: "timeEntries.listForUser",
      });
      const begun = performance.now();
      await run.backfill();
      assert.ok(
        performance.now() - begun >= RETRY_AFTER_S * 1_000 + DEFAULT_WAIT_MS,
        "The job waited for both rate limits.",
      );
      const statuses = (action: string) =>
        clock.requests
          .filter((request) => request.action === action)
          .map((request) => request.status);
      assert.deepEqual(statuses("users.list"), [429, 200]);
      assert.deepEqual(
        statuses("timeEntries.listForUser").slice(0, 2),
        [429, 200],
      );
      assert.deepEqual(
        await missingSeeded(run.db, clock.workspaceId),
        seededLacks,
      );
    });

    test(`the backfill stops after ${JOB_READ_REPEATS} waits for one read`, async () => {
      await using run = await lab({ store, emulator: workspace() });
      run.clock.inject({
        kind: "clockify-429",
        retryAfter: 0,
        remaining: JOB_READ_REPEATS + 1,
        operation: "users.list",
      });
      const started = await run.startBackfill();
      assert.equal(await run.finished(started.subjectId), "failed");
      assert.equal(
        run.clock.requests.filter(({ action }) => action === "users.list")
          .length,
        JOB_READ_REPEATS + 1,
      );
      assert.deepEqual(
        (await receipts(run.db, run.clock, started.subjectId)).map(
          ({ status }) => status,
        ),
        ["failed"],
      );
    });

    test("a webhook that meets a 429 fails, and its redelivery counts once", async () => {
      await using run = await lab({ store, emulator: workspace() });
      const { clock } = run;
      clock.inject({
        kind: "clockify-429",
        retryAfter: RETRY_AFTER_S,
        remaining: 1,
        operation: "workspaces.get",
      });
      const entry = clock.state.entries.find(
        ({ id }) => id === FIXTURE_ENTRY_ID,
      );
      const delivery = { idempotencyKey: crypto.randomUUID() };
      const send = () => clock.sendWebhook("NEW_TIME_ENTRY", entry, delivery);
      assert.equal((await send()).status, 500, "The first attempt fails.");
      assert.ok((await send()).ok, "Clockify's redelivery succeeds.");
      assert.ok((await send()).ok, "A repeated delivery is accepted.");
      const counts = await run.db.run(
        sql("SELECT received FROM entry_counts WHERE workspace_id = ?", [
          clock.workspaceId,
        ]),
      );
      assert.deepEqual(
        counts.map(({ received }) => Number(received)),
        [1],
      );
    });
  });
}
