import { expect, it } from "vitest";
import { CLOCKIFY_KIT_MIGRATIONS, CLOCKIFY_KIT_NAMESPACE } from "../src/define/kit";
import { CLOCKIFY_JOB_MIGRATIONS } from "../src/jobs/schema";
import {
  CLOCKIFY_PLAN_JOURNAL_MIGRATIONS,
  CLOCKIFY_PLAN_JOURNAL_NAMESPACE,
} from "../src/jobs/plan-journal";
import { CLOCKIFY_SDK_MIGRATIONS } from "../src/stores/schema";
import {
  CLOCKIFY_JOBS_NAMESPACE,
  CLOCKIFY_SDK_NAMESPACE,
  defineInstallationTable,
  migrate,
  type SqlDialect,
  type SqlMigration,
  type SqlStatement,
} from "../src/stores/sql";

/** The digest that `migrate` stores for each version, by version. */
async function digests(
  dialect: SqlDialect,
  namespace: string,
  migrations: readonly SqlMigration[],
) {
  const stored: Record<number, string> = {};
  const atomic = async (statements: readonly SqlStatement[]) => {
    for (const { sql, params } of statements)
      if (sql.startsWith("INSERT INTO clockify_migration_digests"))
        stored[Number(params[1])] = String(params[2]);
    return [];
  };
  await migrate({ dialect, run: async () => [], atomic }, { namespace, migrations });
  return stored;
}

const tables: SqlMigration[] = [
  {
    version: 1,
    statements: [
      defineInstallationTable({
        name: "notes",
        columnsSql: "id TEXT NOT NULL, note TEXT NOT NULL",
        primaryKeySql: "workspace_id, addon_id, id",
      }),
      defineInstallationTable({
        name: "hours",
        columnsSql: "id TEXT NOT NULL, hours INTEGER NOT NULL",
        primaryKeySql: "PRIMARY KEY (workspace_id, addon_id, id)",
        extraConstraintsSql: "CHECK (hours >= 0)",
      }),
    ],
  },
];

/** The digests of the shipped versions, and those that PostgreSQL has instead. */
const shipped: [string, readonly SqlMigration[], Record<number, string>, Record<number, string>][] =
  [
    [
      CLOCKIFY_SDK_NAMESPACE,
      CLOCKIFY_SDK_MIGRATIONS,
      {
        1: "1f31d2b9e582ee7fc99bf2c81dfaceb393e566b7b0e029c6d8f48dc9cbc5c8a8",
        2: "277925f8f75907f97ccd7e7cce2f80091a7c2c62ac8367877b6c00019498ac88",
        3: "97b9a86147d7ef70e199042db09ff92aa94b2b5053874710acf2849f03a7394c",
        4: "28d682fa5b68425669b7c7ac0e30ce3baf90b9c0fc433a417035cafc7aa57f9d",
      },
      { 3: "2812ac9c0809ded75016be6e348c5ee933d4d1cffea6c5fefb2371c8c9146bfd" },
    ],
    [
      CLOCKIFY_JOBS_NAMESPACE,
      CLOCKIFY_JOB_MIGRATIONS,
      {
        1: "46ca5cfefd3c56565962057dcf824ef3df4a26e8f6b3162f8ef3aa06aa623ed6",
        2: "8c1f3bc739ba4f3c32c9913b5ffe7bd790e755fdacf580232f6fae488dd5a661",
        3: "5ba0a267ff54fc317d17ce8e54ecca4f09d3c80e9a1092e3d896eccf1500f10e",
        4: "efb6ad6bcc1b23429e1e2583aac91320b12d1907c13cdbfdf6c5b6e37eb90d57",
        5: "a42827ef634d1ed49dc5b33da151c4187dd1745dc6e32d1787f76c8fdc53b2b9",
        6: "15d0d47acbb8543105109a8e1fac34ebec36d2e8b5302d0120c1cc304ad46a9f",
        7: "0a2dc891daba069a1f9fc5c19983b222b60a07044ad3e1c0f856d4cf2e7df0f0",
      },
      {
        2: "0affecbf58635734bb0c9df7664c5712080239d806a86ff225217497f97f4417",
        3: "28535258f97d223c04ff51a4c78a54c4ed33ff71b7649b59c74d641661b671ce",
      },
    ],
    [
      CLOCKIFY_KIT_NAMESPACE,
      CLOCKIFY_KIT_MIGRATIONS,
      {
        1: "49499acd44002e39e1f567ff721ba0963bbd3c110010623acdc75e7d73944eea",
        2: "39877cc9266b63729329867ff3cb90d75db6d8493aeca90a1a03a085d3338968",
        3: "6febeded5446874cfa995fe833778cc11be0a487dbd5beb3c41f7aff753d0b04",
        4: "d9eb44eee786afa59a2b726b8cbd7f4833697371a353af960670f816c22fb8f2",
      },
      {},
    ],
    [
      CLOCKIFY_PLAN_JOURNAL_NAMESPACE,
      CLOCKIFY_PLAN_JOURNAL_MIGRATIONS,
      { 1: "ed2465dd0af77c6ddcc7b5d5f10d3e9a345e5decbb86f2fbb9b3c93aa3a590ac" },
      {},
    ],
    [
      "defineInstallationTable",
      tables,
      { 1: "00bab653c66ce564f32d641ef9e824050938988e69d345f445d867b52ed93374" },
      {},
    ],
  ];

it.each(shipped)(
  "keeps the statements of each migration of %s",
  async (name, migrations, all, postgres) => {
    for (const dialect of ["sqlite", "d1", "postgres"] as const)
      expect(
        await digests(dialect, name, migrations),
        `A migration of ${name} has other statements on ${dialect}. A migration that has shipped never changes: an installed add-on would refuse to start. Put the statements back, and add a new version. Add the digest of a new version here.`,
      ).toEqual(dialect === "postgres" ? { ...all, ...postgres } : all);
  },
);

it("knows a quoted text of each database from the layout around it", async () => {
  const digest = async (dialect: SqlDialect, statement: string) =>
    (await digests(dialect, "addon:x", [{ version: 1, statements: [statement] }]))[1];
  for (const [dialect, ran, other] of [
    ["postgres", String.raw`SELECT E'a\'  b'`, String.raw`SELECT E'a\' b'`],
    ["postgres", String.raw`SELECT E'a\'--b'`, String.raw`SELECT E'a\'--c'`],
    ["postgres", "SELECT $t$a  b$t$", "SELECT $t$a b$t$"],
    ["postgres", "SELECT 1 = -1", "SELECT 1 =-1"],
    ["sqlite", "SELECT 1 AS [a  b]", "SELECT 1 AS [a b]"],
  ] as const)
    expect(await digest(dialect, ran), ran).not.toBe(await digest(dialect, other));
  expect(await digest("postgres", "SELECT /* a /* b */ c */ (1)")).toBe(
    await digest("postgres", "SELECT(1)"),
  );
});
