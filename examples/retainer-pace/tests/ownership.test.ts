import assert from "node:assert/strict";
import { test } from "node:test";
import {
  sql,
  type SqlDatabase,
  type SqlStatement,
} from "@apet97/clockify-addon-sdk/stores/sql";
import { APP, CLIENT, entry, HOUR, lab, SITE, stores } from "./lab.js";

const DAY = 24 * HOUR;
const id = (n: number) => (0xe00 + n).toString(16).padStart(24, "0");
const TABLES = ["project_clients", "entries", "reconciliations"] as const;

/** The four writes of a reconciliation, by the start of their SQL. */
const BOUNDARIES = {
  mappings: ["INSERT INTO project_clients"],
  entries: [
    "INSERT INTO entries",
    "DELETE FROM entries WHERE workspace_id = ? AND entry_id",
  ],
  reconciliation: ["INSERT INTO reconciliations"],
  pruning: ["DELETE FROM entries WHERE workspace_id = ? AND started_at <"],
} as const;

/** Ways a job stops owning its run while it works. */
const ENDINGS = {
  "lease released": "DELETE FROM clockify_job_leases",
  "lease expired":
    "UPDATE clockify_job_leases SET expires_at = 0, confirmed_until = 0",
  "installation deactivated":
    "UPDATE clockify_installations SET status = 'INACTIVE'",
} as const;

async function snapshot(db: SqlDatabase) {
  const tables: Record<string, string[]> = {};
  for (const table of TABLES)
    tables[table] = (await db.run(sql(`SELECT * FROM ${table}`)))
      .map((row) =>
        JSON.stringify(row, (_, value: unknown) =>
          typeof value === "bigint" ? value.toString() : value,
        ),
      )
      .sort();
  return tables;
}

/**
 * The add-on's store ends the job's ownership just before the first statement batch that writes `boundary`, after the
 * job's last check passed. The test records the application tables at that moment.
 */
function interrupt(
  boundary: keyof typeof BOUNDARIES,
  ending: string,
  raw: () => SqlDatabase,
) {
  let armed = false;
  let before: Awaited<ReturnType<typeof snapshot>> | undefined;
  const hits = (statements: readonly SqlStatement[]) =>
    statements.some((statement) =>
      BOUNDARIES[boundary].some((start) => statement.sql.startsWith(start)),
    );
  async function maybeEnd(statements: readonly SqlStatement[]) {
    if (!armed || !hits(statements)) return;
    armed = false;
    before = await snapshot(raw());
    assert.equal((await raw().run(sql(ending + " RETURNING 1"))).length, 1);
  }
  return {
    arm: () => (armed = true),
    get before() {
      return before;
    },
    wrap: (db: SqlDatabase): SqlDatabase => ({
      dialect: db.dialect,
      async run(statement) {
        await maybeEnd([statement]);
        return db.run(statement);
      },
      async atomic(statements) {
        await maybeEnd(statements);
        return db.atomic(statements);
      },
      ...(db.withMigrationLock && {
        withMigrationLock: db.withMigrationLock.bind(db),
      }),
    }),
  };
}

for (const store of stores)
  for (const boundary of Object.keys(BOUNDARIES) as (keyof typeof BOUNDARIES)[])
    for (const [name, ending] of Object.entries(ENDINGS))
      test(`${store}: a reconciliation that stops owning its run before the ${boundary} write changes no table (${name})`, async (t) => {
        const now = Date.now();
        const test: { db?: SqlDatabase } = {};
        const gap = interrupt(boundary, ending, () => {
          assert.ok(test.db);
          return test.db;
        });
        const it = await lab(t, store, {
          entries: [
            entry(id(1), SITE, now - 2 * DAY, now - 2 * DAY + 2 * HOUR),
            entry(id(2), APP, now - DAY, now - DAY + HOUR),
          ],
          wrap: gap.wrap,
        });
        test.db = it.db;
        await it.save({ target: "client", id: CLIENT });
        // Give each boundary something to write: a missing mapping, a changed entry, an entry that Clockify does not
        // have, and an entry older than the add-on keeps.
        await it.db.run(sql("DELETE FROM project_clients"));
        it.change(entry(id(2), APP, now - DAY, now - DAY + 2 * HOUR), true);
        await it.db.run(
          sql(
            "UPDATE entries SET version = 'stale', observed_at = 0 WHERE entry_id = ?",
            [id(1)],
          ),
        );
        for (const [entryId, startedAt] of [
          [id(8), now - 3 * DAY],
          [id(9), now - 185 * DAY],
        ] as const)
          await it.db.run(
            sql(
              "INSERT INTO entries (workspace_id, entry_id, project_id, state, started_at, seconds, version, source, observed_at) VALUES (?, ?, ?, 'finished', ?, 60, 'old', 'report', 0)",
              [it.clock.workspaceId, entryId, SITE, startedAt],
            ),
          );
        gap.arm();
        await it.reconcile("interrupted");
        assert.ok(gap.before, `The job reached the ${boundary} write.`);
        assert.deepEqual(await snapshot(it.db), gap.before);
      });
