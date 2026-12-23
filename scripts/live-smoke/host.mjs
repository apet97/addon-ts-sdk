// Runs an example inside this process, and reads the database of an example.
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { register } from "tsx/esm/api";
import { serve } from "@apet97/clockify-addon-sdk/runtime/node";
import { createPostgresDatabase } from "@apet97/clockify-addon-sdk/stores/postgres";
import {
  createSqliteDatabase,
  initializeClockifyStores,
} from "@apet97/clockify-addon-sdk/stores/sqlite";
import {
  createClockifyAesGcmTokenCodec,
  wrapClockifyInstallationStoreWithEncryption,
} from "@apet97/clockify-addon-sdk";

const root = resolve(import.meta.dirname, "../..");
register();

/** An example, with what its own files say about it. `load` imports one of its source files. */
export async function readExample(example) {
  const directory = join(root, "examples", example);
  const json = async (file) =>
    JSON.parse(await readFile(join(directory, file), "utf8"));
  return {
    directory,
    spec: await json("addon.spec.json"),
    manifest: await json("manifest.json"),
    load: (file) => import(pathToFileURL(join(directory, file)).href),
  };
}

/** Which migrations ran. They describe the database, not a workspace, and stay after the removal. */
const schemaRecords = new Set([
  "clockify_migrations",
  "clockify_migration_digests",
]);

/** The database of an example. `place` is the file of a SQLite database, or the address of a PostgreSQL one. */
export function storeOf(kind, place) {
  async function open() {
    if (kind === "sqlite") return createSqliteDatabase(place);
    const { default: pg } = await import("pg");
    const pool = new pg.Pool({ connectionString: place });
    return { ...createPostgresDatabase(pool), close: () => pool.end() };
  }
  async function using(work) {
    const db = await open();
    try {
      return await work(db, (sql, ...params) => db.run({ sql, params }));
    } finally {
      await db.close();
    }
  }
  return {
    /** Each table with a row in it, and how many. */
    rows: () =>
      using(async (db, query) => {
        const tables = await query(
          kind === "sqlite"
            ? "SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
            : "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = current_schema()",
        );
        const counted = [];
        for (const { name } of tables) {
          const [{ n }] = await query(`SELECT count(*) AS n FROM "${name}"`);
          if (Number(n) > 0 && !schemaRecords.has(name))
            counted.push([name, Number(n)]);
        }
        return counted;
      }),
    /** The installation, with its token decrypted. It stays in this process. */
    installation: (workspaceId, secret) =>
      using(async (db, query) => {
        const [{ id }] = await query(
          "SELECT addon_id AS id FROM clockify_installations WHERE workspace_id = ?",
          workspaceId,
        );
        const { installations } = await initializeClockifyStores(db);
        const key = await crypto.subtle.importKey(
          "raw",
          Buffer.from(secret, "base64"),
          "AES-GCM",
          false,
          ["encrypt", "decrypt"],
        );
        return wrapClockifyInstallationStoreWithEncryption(
          installations,
          createClockifyAesGcmTokenCodec(key),
        ).load(workspaceId, id);
      }),
  };
}

/** A schema of its own in a PostgreSQL database, with the address that leads to it. */
export async function postgresSchema(address, schema) {
  const { default: pg } = await import("pg");
  async function run(text) {
    const client = new pg.Client({ connectionString: address });
    await client.connect();
    try {
      await client.query(text);
    } finally {
      await client.end();
    }
  }
  await run(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
  const url = new URL(address);
  url.searchParams.set("options", `-c search_path=${schema}`);
  return { url: url.href, drop: () => run(`DROP SCHEMA "${schema}" CASCADE`) };
}

/**
 * Start an example in this process. `env` is the environment that its own process would get, and `options` are more
 * options of the runtime. `check` starts the scheduled jobs that are due and waits until they have ended.
 */
export async function host({ load }, { env, ...options }) {
  const { addon } = await load("src/generated/addon.ts");
  const { tokenCodec } = await load("src/generated/codec.ts");
  const server = await serve(addon, {
    ...options,
    env,
    port: 0,
    codec: tokenCodec(env.ADDON_KEY),
  });
  return {
    handle: (request) => {
      const { pathname, search } = new URL(request.url);
      return fetch(server.url + pathname + search, request);
    },
    async check() {
      for (const run of await server.addon.runSchedules())
        if (run.status === "started") await run.completion;
    },
    close: () => server.close(),
  };
}
