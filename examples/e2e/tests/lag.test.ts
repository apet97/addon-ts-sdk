import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  FIXTURE_ENTRY_ID,
  lab,
  missing,
  missingSeeded,
  receipts,
  requiring,
  seededLacks,
  stores,
  webhookBody,
  workspace,
} from "../src/harness.js";

const LIST_LAG_MS = 5_000;
const LIST_PAGES = 10;
const SLOW_RESPONSE_MS = 400;
const JOB_LEASE = { leaseMs: 1_000, renewIntervalMs: 100 };

for (const store of stores) {
  describe(`${store}: Clockify lag`, () => {
    test("a list that trails a deletion does not bring the entry back", async () => {
      let deleted = false;
      await using run = await lab({
        store,
        emulator: {
          ...workspace(),
          visibilityDelayMs: { timeEntries: LIST_LAG_MS },
        },
        // The emulator delays every read. In the recordings a read by ID got this 400 at once after each deletion.
        onAnswer: (url) =>
          deleted && url.endsWith(`/time-entries/${FIXTURE_ENTRY_ID}`)
            ? Response.json(
                {
                  code: 501,
                  message: "Time entry doesn't belong to Workspace",
                },
                { status: 400 },
              )
            : undefined,
      });
      const { clock, db } = run;
      await run.backfill();
      const deletedId = FIXTURE_ENTRY_ID;
      assert.equal(
        (await missing(db, clock.workspaceId)).get(deletedId),
        "project",
      );

      const owner = clock.asUser(clock.userId, { settings: requiring });
      const workspaceUrl = `${clock.backendUrl}/workspaces/${clock.workspaceId}`;
      const listed = async () => {
        for (let page = 1; page <= LIST_PAGES; page++) {
          const response = await owner.fetch(
            `${workspaceUrl}/user/${clock.userId}/time-entries?page=${page}&page-size=200`,
          );
          const entries = (await response.json()) as { id: string }[];
          if (entries.some(({ id }) => id === deletedId)) return true;
          if (entries.length < 200) return false;
        }
        assert.fail(`The owner has more than ${LIST_PAGES} pages of entries.`);
      };
      const entry = await (
        await owner.fetch(`${workspaceUrl}/time-entries/${deletedId}`)
      ).json();
      deleted = true;
      const removed = await owner.fetch(
        `${workspaceUrl}/time-entries/${deletedId}`,
        { method: "DELETE" },
      );
      assert.equal(removed.status, 204);
      assert.ok(
        (await clock.sendWebhook("TIME_ENTRY_DELETED", webhookBody(entry))).ok,
        "The deletion webhook is accepted.",
      );
      assert.ok(!(await missing(db, clock.workspaceId)).has(deletedId));

      assert.ok(await listed(), "The list still shows the deleted entry.");
      await run.backfill();
      assert.ok(
        !(await missing(db, clock.workspaceId)).has(deletedId),
        "A trailing list does not bring the deleted entry back.",
      );

      await clock.advance(LIST_LAG_MS);
      assert.ok(!(await listed()), "The list catches up.");
      await run.backfill();
      assert.ok(!(await missing(db, clock.workspaceId)).has(deletedId));
      assert.deepEqual(await missingSeeded(db, clock.workspaceId), seededLacks);
    });

    test("a reading is as old as its request, so a backfill corrects one that arrived late", async () => {
      let later = 0;
      let onRead: (() => void) | undefined;
      await using run = await lab({
        store,
        emulator: workspace(),
        now: () => Date.now() + later,
        onAnswer: (url) => {
          if (url.endsWith(`/time-entries/${FIXTURE_ENTRY_ID}`)) onRead?.();
          return undefined;
        },
      });
      const { clock, db } = run;
      const entry = clock.state.entries.find(
        ({ id }) => id === FIXTURE_ENTRY_ID,
      );
      assert.ok(entry);
      const { projectId } = clock.state.entries.find(
        (other) => other.projectId,
      )!;
      onRead = () => {
        // The answer takes 10 seconds, and the entry gets its project meanwhile, without a webhook. After 15 seconds the
        // kit gives the delivery to Clockify's next attempt.
        onRead = undefined;
        entry.projectId = projectId;
        later += 10_000;
      };
      const { timeInterval, userId, description } = entry;
      const sent = await clock.sendWebhook("NEW_TIME_ENTRY", {
        workspaceId: clock.workspaceId,
        id: FIXTURE_ENTRY_ID,
        userId,
        description,
        billable: false,
        projectId: null,
        timeInterval,
      });
      assert.equal(sent.status, 204);
      assert.equal(
        (await missing(db, clock.workspaceId)).get(FIXTURE_ENTRY_ID),
        "project",
      );
      // 65 seconds after the request and 55 after the answer. A backfill leaves a webhook of the last 60 seconds alone.
      later += 55_000;
      await run.backfill();
      assert.ok(!(await missing(db, clock.workspaceId)).has(FIXTURE_ENTRY_ID));
    });

    test("a slow Clockify keeps the job lease, and a second start waits for the first", async () => {
      await using run = await lab({
        store,
        emulator: workspace(),
        latencyMs: SLOW_RESPONSE_MS,
        jobOptions: JOB_LEASE,
      });
      const begun = performance.now();
      const started = await run.startBackfill();
      assert.equal(started.status, "started");
      const { status, reason } = await run.startBackfill();
      assert.deepEqual(
        { status, reason },
        { status: "refused", reason: "open-subject-exists" },
      );
      assert.equal(await run.finished(started.subjectId), "succeeded");
      assert.ok(
        performance.now() - begun > 2 * JOB_LEASE.leaseMs,
        "The job outlived two leases.",
      );
      assert.deepEqual(await receipts(run.db, run.clock, started.subjectId), [
        { status: "succeeded", error: null },
      ]);
      assert.deepEqual(
        await missingSeeded(run.db, run.clock.workspaceId),
        seededLacks,
      );
    });
  });
}
