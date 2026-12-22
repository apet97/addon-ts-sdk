import { expect, it } from "vitest";
import { migrate, sql, type SqlDatabase, type SqlMigration } from "../src/stores/sql";

/** What the database keeps of the migrations that ran, on each store. */
export function migrationDigestTests(open: () => Promise<SqlDatabase>) {
  const namespace = "addon:digests";
  const created: SqlMigration = {
    version: 1,
    statements: [
      "CREATE TABLE digest_notes (id TEXT NOT NULL, note TEXT NOT NULL DEFAULT 'a  b')",
      sql("INSERT INTO digest_notes (id) VALUES (?)", ["first"]),
    ],
  };
  const more: SqlMigration = {
    version: 2,
    statements: ["CREATE TABLE digest_more (id TEXT NOT NULL)"],
  };
  const digests = (db: SqlDatabase) =>
    db.run(
      sql(
        "SELECT version, digest FROM clockify_migration_digests WHERE namespace = ? ORDER BY version",
        [namespace],
      ),
    );

  it("refuses a migration that ran with other statements, before it runs the next one", async () => {
    const db = await open();
    const run = (...migrations: SqlMigration[]) => migrate(db, { namespace, migrations });
    expect(await run(created)).toEqual([1]);
    const stored = await digests(db);
    expect(stored).toEqual([{ version: 1, digest: expect.stringMatching(/^[0-9a-f]{64}$/) }]);

    const [table, insert] = created.statements as [string, SqlMigration["statements"][number]];
    for (const statements of [
      [table.replace("note TEXT", "body TEXT"), insert],
      [table.replace("a  b", "a b"), insert],
      [table.replace("a  b", "--"), insert],
      [table, sql("INSERT INTO digest_notes (id) VALUES (?)", ["second"])],
      [table],
    ])
      await expect(run({ version: 1, statements }, more)).rejects.toThrow(
        /^Migration 1 of addon:digests ran in this database with other statements.* Put back the statements of version 1 that ran, and give the change a new version above 2\. .*If the kit or one of its helpers wrote them, .*stay on the version of the kit before it\./,
      );
    expect(await digests(db)).toEqual(stored);

    // A new layout is no change, and the version after the refused one still runs.
    for (const laidOut of [
      "CREATE TABLE digest_notes\n(id TEXT NOT NULL,\n  note TEXT NOT NULL DEFAULT 'a  b')\n",
      "CREATE TABLE digest_notes (\n  id TEXT NOT NULL,\n  note TEXT NOT NULL DEFAULT 'a  b'\n);",
      "CREATE TABLE digest_notes(id TEXT NOT NULL,note TEXT NOT NULL DEFAULT 'a  b')",
      "-- Notes, (one row each);\r\nCREATE TABLE digest_notes (\r\n  id/* key */TEXT NOT NULL, -- the ID's text\r\n  note TEXT NOT NULL DEFAULT 'a  b'\r\n)",
    ])
      expect(await run({ version: 1, statements: [laidOut, insert] })).toEqual([]);
    expect(await run(created, more)).toEqual([2]);
    expect(await db.run(sql("SELECT note FROM digest_notes"))).toEqual([{ note: "a  b" }]);
  });

  it("gives a migration that ran before the digests the digest of its statements at the next start", async () => {
    const db = await open();
    const run = (...migrations: SqlMigration[]) => migrate(db, { namespace, migrations });
    await run(created);
    const stored = await digests(db);
    // What an earlier kit leaves: the number, and no table of digests.
    await db.run(sql("DROP TABLE clockify_migration_digests"));
    expect(await run(created)).toEqual([]);
    expect(await digests(db)).toEqual(stored);
    await expect(run({ version: 1, statements: more.statements })).rejects.toThrow(
      /^Migration 1 of addon:digests/,
    );
  });
}
