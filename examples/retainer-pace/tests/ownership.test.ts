import assert from "node:assert/strict";
import { test } from "node:test";
import {
  sql,
  type SqlDatabase,
  type SqlStatement,
} from "@apet97/clockify-addon-sdk/stores/sql";
import { CLIENT, entry, HOUR, lab, SITE, stores } from "./lab.js";

const DAY = 24 * HOUR;
const ENTRY = "000000000000000000000e01";
const TABLES = ["project_clients", "reconciliations"] as const;

/** The two writes of the reconciled handler, by the start of their SQL. The SDK makes the job's other writes. */
const BOUNDARIES = {
  mappings: "INSERT INTO project_clients",
  reconciliation: "INSERT INTO reconciliations",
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
      statement.sql.startsWith(BOUNDARIES[boundary]),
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
            entry(ENTRY, SITE, now - 2 * DAY, now - 2 * DAY + 2 * HOUR),
          ],
          wrap: gap.wrap,
        });
        test.db = it.db;
        await it.save({ target: "client", id: CLIENT });
        await it.db.run(sql("DELETE FROM project_clients"));
        gap.arm();
        await it.reconcile("interrupted");
        assert.ok(gap.before, `The job reached the ${boundary} write.`);
        assert.deepEqual(await snapshot(it.db), gap.before);
      });
