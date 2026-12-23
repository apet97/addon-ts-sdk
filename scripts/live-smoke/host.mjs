// Runs an example inside this process, and reads the database of an example.
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { register } from "tsx/esm/api";
import { serve } from "@apet97/clockify-addon-sdk/runtime/node";
import { createD1Database } from "@apet97/clockify-addon-sdk/stores/d1";
import { createPostgresDatabase } from "@apet97/clockify-addon-sdk/stores/postgres";
import {
  createSqliteDatabase,
  initializeClockifyStores,
} from "@apet97/clockify-addon-sdk/stores/sqlite";
import {
  createClockifyAesGcmTokenCodec,
  wrapClockifyInstallationStoreWithEncryption,
} from "@apet97/clockify-addon-sdk";

/** The name of everything that a run makes. */
export const RUN_NAME = "zz-live-smoke";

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

/** The database of an example. `place` is the file of a SQLite database, the address of a PostgreSQL one, or a D1 binding. */
export function storeOf(kind, place) {
  async function open() {
    if (kind === "sqlite") return createSqliteDatabase(place);
    if (kind === "d1")
      return { ...createD1Database(place), close: () => undefined };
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
          kind === "postgres"
            ? "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = current_schema()"
            : "SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'",
        );
        const counted = [];
        for (const { name } of tables) {
          const [{ n }] = await query(`SELECT count(*) AS n FROM "${name}"`);
          if (Number(n) > 0 && !schemaRecords.has(name))
            counted.push([name, Number(n)]);
        }
        return counted;
      }),
    /** The runs of the add-on's jobs that its database still knows. */
    jobs: () =>
      using(async (db, query) =>
        (await query("SELECT kind, status FROM clockify_job_receipts")).map(
          ({ kind, status }) => ({ job: JSON.parse(kind)[0], status }),
        ),
      ),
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
 * The entry of a Worker whose scheduled jobs can run at another time: `?time=` of the trigger is their clock, and only
 * theirs. A page needs the real time, because it checks when the token of the person ends.
 */
const workerEntry = `import { env } from "cloudflare:workers";
import { worker } from "@apet97/clockify-addon-sdk/runtime/worker";
import { addon } from "./src/generated/addon.ts";
import { tokenCodec } from "./src/generated/codec.ts";
let ahead = 0;
const app = worker(addon, {
  publicKey: env.PUBLIC_KEY,
  codec: tokenCodec(env.ADDON_KEY),
  now: () => Date.now() + ahead,
});
export default {
  fetch: app.fetch,
  async scheduled(event, bindings) {
    ahead = event.scheduledTime - Date.now();
    const tasks = [];
    try {
      await app.scheduled(event, bindings, { waitUntil: (task) => tasks.push(task) });
      while (tasks.length) await tasks.shift();
    } finally {
      ahead = 0;
    }
  },
};
`;

/** Run a Worker with its D1 database on this machine. With `folder` the database outlives the run. */
async function hostWorker({ directory }, { env, publicKey, fetch, folder }) {
  const { build } = await import("esbuild");
  const {
    Miniflare,
    Response: WorkerResponse,
    convertV4MiniflareOptions,
  } = await import("miniflare");
  const bundle = await build({
    bundle: true,
    format: "esm",
    write: false,
    target: "es2022",
    external: ["cloudflare:workers"],
    stdin: { resolveDir: directory, contents: workerEntry },
  });
  const plain = async (message) => ({
    headers: Object.fromEntries(message.headers),
    body: message.body && (await message.arrayBuffer()),
  });
  const runtime = new Miniflare({
    ...convertV4MiniflareOptions({
      modules: true,
      script: bundle.outputFiles[0].text,
      compatibilityDate: "2026-07-12",
      bindings: { ...env, ...(publicKey && { PUBLIC_KEY: publicKey }) },
      d1Databases: ["DB"],
      unsafeTriggerHandlers: true,
      async outboundService(request) {
        const { method, url } = request;
        const toStandIn =
          env.OUTSIDE_LOCAL_ORIGIN && url.startsWith(env.OUTSIDE_LOCAL_ORIGIN);
        const send = toStandIn ? globalThis.fetch : fetch;
        const answer = await send(url, { method, ...(await plain(request)) });
        const { headers, body } = await plain(answer);
        // fetch has decoded the body already.
        delete headers["content-encoding"];
        delete headers["content-length"];
        return new WorkerResponse(body, { status: answer.status, headers });
      },
    }),
    ...(folder && { resourcePersistencePath: folder }),
  });
  await runtime.ready;
  return {
    d1: await runtime.getD1Database("DB"),
    async handle(request) {
      const { method, url } = request;
      const answer = await runtime.dispatchFetch(url, {
        method,
        ...(await plain(request)),
      });
      const { headers, body } = await plain(answer);
      return new Response(body, { status: answer.status, headers });
    },
    async check(at = Date.now()) {
      const answer = await runtime.dispatchFetch(
        `http://localhost/cdn-cgi/local/scheduled?time=${at}`,
      );
      const outcome = await answer.text();
      if (!answer.ok) throw new Error(`The trigger answered ${outcome}.`);
    },
    close: () => runtime.dispose(),
  };
}

async function hostNode({ load }, { env, ...options }) {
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

/** The status of an event that the add-on did not get. */
export const WITHHELD = 205;

/**
 * Start an example in this process. `env` is the environment that its own process would get. `check` starts the scheduled
 * jobs that are due and waits until they have ended.
 *
 * With `ownEntriesOnly` the add-on gets no event about an entry that is not of this run. It is for an add-on that changes
 * the entries of everybody and has no setting to stop that.
 */
export async function host(example, { ownEntriesOnly, ...options }) {
  const served =
    example.spec.runtime === "worker"
      ? await hostWorker(example, options)
      : await hostNode(example, options);
  if (!ownEntriesOnly) return served;
  return {
    ...served,
    async handle(request) {
      if (new URL(request.url).pathname.startsWith("/webhooks/")) {
        const entry = await request
          .clone()
          .json()
          .catch(() => undefined);
        if (entry?.description !== RUN_NAME)
          return new Response(null, { status: WITHHELD });
      }
      return served.handle(request);
    },
  };
}
