import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { validateClockifyManifest } from "@apet97/clockify-addon-sdk";
import {
  serve,
  type RunningAddon,
} from "@apet97/clockify-addon-sdk/runtime/node";
import {
  createPostgresDatabase,
  sql,
  type SqlDatabase,
} from "@apet97/clockify-addon-sdk/stores/postgres";
import { createSqliteDatabase } from "@apet97/clockify-addon-sdk/stores/sqlite";
import { refusalLog } from "@apet97/clockify-addon-sdk/testing";
import {
  emulateAddon,
  type AddonEmulator,
  type EmulateAddonOptions,
} from "@apet97/clockify115-testkit/addon";
import { emulatorSettings } from "@apet97/clockify115-testkit/emulator";
import { Pool } from "pg";
import { addon as sqliteAddon } from "../../required-fields-audit/src/generated/addon.js";
import { tokenCodec as sqliteCodec } from "../../required-fields-audit/src/generated/codec.js";
import sqliteManifest from "../../required-fields-audit/manifest.json" with { type: "json" };
import { addon as postgresAddon } from "../../required-fields-audit-pg/src/generated/addon.js";
import { tokenCodec as postgresCodec } from "../../required-fields-audit-pg/src/generated/codec.js";
import postgresManifest from "../../required-fields-audit-pg/manifest.json" with { type: "json" };

const PARENT_ORIGIN = "https://app.clockify.me";
const BACKFILL_ACTION = "/actions/backfill";
const JOINED_PROJECT = "000000000000000000000a01";
/** The emulator's default owner. */
const OWNER_ID = "000000000000000000000002";
/** The emulator's own finished owner entry without a project. The emulator records deletions of its own entries only. */
export const FIXTURE_ENTRY_ID = "000000000000000000001201";
const SEEDED_ENTRIES = 450;
const HOUR_MS = 3_600_000;
const JOB_POLLS = 1_000;
const POLL_MS = 10;

export const projects = {
  sqlite: {
    addon: sqliteAddon,
    codec: sqliteCodec,
    manifest: manifestOf(sqliteManifest),
  },
  postgres: {
    addon: postgresAddon,
    codec: postgresCodec,
    manifest: manifestOf(postgresManifest),
  },
} as const;
export type Store = keyof typeof projects;
export const stores = Object.keys(projects) as Store[];

function manifestOf(value: unknown) {
  const validated = validateClockifyManifest(value);
  assert.ok(validated.ok, "The generated manifest is valid.");
  return validated.value;
}

/** Recorded workspace settings that also require a project and a description. */
export const requiring = {
  ...emulatorSettings(),
  forceProjects: true,
  forceDescription: true,
};

/** The emulated workspace: the owner has three pages of finished entries. Every third lacks a project, the next a description. */
export function workspace(
  now = Date.now(),
): Pick<EmulateAddonOptions, "settings" | "now" | "seed"> {
  return {
    settings: requiring,
    now: new Date(now).toISOString(),
    seed: {
      entries: Array.from({ length: SEEDED_ENTRIES }, (_, index) => ({
        id: seededId(index),
        userId: OWNER_ID,
        description: index % 3 === 2 ? "" : `Entry ${index}`,
        projectId: index % 3 === 1 ? null : JOINED_PROJECT,
        timeInterval: {
          start: new Date(now - (index + 2) * HOUR_MS).toISOString(),
          end: new Date(now - (index + 1) * HOUR_MS).toISOString(),
          duration: "PT1H",
        },
      })),
    },
  };
}

type Rate = { readonly amount: number } | null;

/** The body of an entry's webhook. It gives a rate as a number, where the API gives an object with a currency. */
export function webhookBody(entry: unknown) {
  const { hourlyRate, costRate, ...fields } = entry as {
    hourlyRate?: Rate;
    costRate?: Rate;
  };
  return {
    ...fields,
    hourlyRate: hourlyRate?.amount ?? null,
    costRate: costRate?.amount ?? null,
  };
}

function seededId(index: number): string {
  return (0x2000 + index).toString(16).padStart(24, "0");
}

/** What the backfill must find among the seeded entries, by entry ID. */
export const seededLacks: ReadonlyMap<string, string> = new Map(
  Array.from({ length: SEEDED_ENTRIES }, (_, index) => index)
    .filter((index) => index % 3 !== 0)
    .map((index) => [
      seededId(index),
      index % 3 === 1 ? "project" : "description",
    ]),
);

function postgresUrl(): string {
  const url = process.env.CLOCKIFY_TEST_POSTGRES_URL;
  assert.ok(
    url,
    "Set CLOCKIFY_TEST_POSTGRES_URL to an isolated PostgreSQL 16 test database.",
  );
  return url;
}

/** Open a database at a location that `database` created. */
export function openDatabase(
  store: Store,
  location: string,
): SqlDatabase & { close(): Promise<void> | void } {
  switch (store) {
    case "sqlite":
      return createSqliteDatabase(location);
    case "postgres": {
      const pool = new Pool({
        connectionString: postgresUrl(),
        connectionTimeoutMillis: 5_000,
      });
      return {
        ...createPostgresDatabase(pool, { schema: location }),
        close: () => pool.end(),
      };
    }
  }
}

/** A durable location that outlives one add-on process: a SQLite file or a PostgreSQL schema. */
export interface Database extends AsyncDisposable {
  readonly store: Store;
  readonly location: string;
}

export async function database(store: Store): Promise<Database> {
  switch (store) {
    case "sqlite": {
      const directory = mkdtempSync(join(tmpdir(), "rfa-e2e-"));
      return {
        store,
        location: join(directory, "addon.sqlite"),
        [Symbol.asyncDispose]: async () =>
          rmSync(directory, { recursive: true, force: true }),
      };
    }
    case "postgres": {
      const pool = new Pool({ connectionString: postgresUrl() });
      const location = "rfa_e2e_" + crypto.randomUUID().replaceAll("-", "");
      await pool.query("CREATE SCHEMA " + location);
      return {
        store,
        location,
        [Symbol.asyncDispose]: async () => {
          await pool.query("DROP SCHEMA " + location + " CASCADE");
          const left = await pool.query(
            "SELECT 1 FROM pg_namespace WHERE nspname = $1",
            [location],
          );
          await pool.end();
          assert.equal(left.rowCount, 0, "The test schema is removed.");
        },
      };
    }
  }
}

export function secret(): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString(
    "base64",
  );
}

export interface Started {
  readonly status: "started" | "refused";
  readonly subjectId: string;
  readonly reason?: string;
}

/** Start the backfill as an administrator does from the settings page. */
export async function startBackfill(clock: AddonEmulator): Promise<Started> {
  const response = await clock.sendFromComponent(BACKFILL_ACTION, {
    method: "POST",
  });
  assert.equal(response.status, 200, "The backfill action answers.");
  return (await response.json()) as Started;
}

/** The entries the add-on lists as lacking a field, by entry ID. */
export async function missing(
  db: SqlDatabase,
  workspaceId: string,
): Promise<Map<string, string>> {
  const rows = await db.run(
    sql(
      "SELECT entry_id, lacks FROM audited_entries WHERE workspace_id = ? AND lacks <> ''",
      [workspaceId],
    ),
  );
  return new Map(rows.map((row) => [String(row.entry_id), String(row.lacks)]));
}

/** The seeded part of `missing`. */
export async function missingSeeded(
  db: SqlDatabase,
  workspaceId: string,
): Promise<Map<string, string>> {
  const found = await missing(db, workspaceId);
  return new Map([...found].filter(([id]) => seededLacks.has(id)));
}

/** The receipts of one job. The SDK job tables key a subject by workspace, add-on and subject ID. */
export async function receipts(
  db: SqlDatabase,
  clock: Pick<AddonEmulator, "workspaceId" | "addonId">,
  subjectId: string,
): Promise<{ status: string; error: string | null }[]> {
  const rows = await db.run(
    sql(
      "SELECT status, error FROM clockify_job_receipts WHERE subject_id = ? ORDER BY started_at, id",
      [JSON.stringify([clock.workspaceId, clock.addonId, subjectId])],
    ),
  );
  return rows.map((row) => ({
    status: String(row.status),
    error: row.error === null ? null : String(row.error),
  }));
}

export interface Lab extends AsyncDisposable {
  readonly clock: AddonEmulator;
  readonly server: RunningAddon;
  readonly db: SqlDatabase;
  startBackfill(): Promise<Started>;
  finished(subjectId: string): Promise<string>;
  /** Start the backfill and require that it succeeds. */
  backfill(): Promise<string>;
}

export interface LabOptions {
  readonly store: Store;
  readonly emulator?: Omit<EmulateAddonOptions, "manifest" | "handler">;
  /** Added to each Clockify response the add-on receives. */
  readonly latencyMs?: number;
  /** Runs when Clockify has answered a request of the add-on. A returned response replaces the answer. */
  readonly onAnswer?: (url: string) => Response | undefined;
  /** The add-on's clock, by default the real time. */
  readonly now?: () => number;
  readonly jobOptions?: {
    readonly leaseMs: number;
    readonly renewIntervalMs: number;
  };
}

/** Run one generated project in this process against the emulator. */
export async function lab(options: LabOptions): Promise<Lab> {
  const { addon, codec, manifest } = projects[options.store];
  const stack = new AsyncDisposableStack();
  const storage = stack.use(await database(options.store));
  const db = openDatabase(options.store, storage.location);
  stack.defer(() => db.close());
  const listening = Promise.withResolvers<RunningAddon>();
  const clock = emulateAddon({
    manifest,
    role: "owner",
    ...options.emulator,
    handler: async (request) => {
      const { url } = await listening.promise;
      return fetch(url + request.url.slice(manifest.baseUrl.length), request);
    },
  });
  stack.defer(() => clock.close());
  // Every request of the add-on passes here: a request that the twin refuses gets a warning.
  Object.assign(clock, { fetch: refusalLog().watch(clock.fetch) });
  const latencyMs = options.latencyMs ?? 0;
  const running = await serve(addon, {
    env: {},
    port: 0,
    publicOrigin: manifest.baseUrl,
    parentOrigin: PARENT_ORIGIN,
    publicKey: clock.publicKeyPem,
    fetch: async (input, init) => {
      await delay(latencyMs);
      const response = await clock.fetch(input, init);
      return options.onAnswer?.(new Request(input, init).url) ?? response;
    },
    db,
    codec: codec(secret()),
    now: options.now,
    ...(options.jobOptions && { jobOptions: options.jobOptions }),
  });
  listening.resolve(running);
  stack.defer(() => running.close());
  const jobs = running.addon.jobs.forInstallation(
    { workspaceId: clock.workspaceId, addonId: clock.addonId },
    () => Promise.reject(new Error("A status read needs no Clockify client.")),
  );
  assert.ok(
    (await clock.sendLifecycle("INSTALLED")).ok,
    "INSTALLED is accepted.",
  );
  async function finished(subjectId: string): Promise<string> {
    for (let poll = 0; poll < JOB_POLLS; poll++) {
      const subject = await jobs.status(subjectId);
      if (subject?.status === "unowned") return subject.state;
      await delay(POLL_MS);
    }
    assert.fail(`Job ${subjectId} did not finish in ${JOB_POLLS} polls.`);
  }
  return {
    clock,
    server: running,
    db,
    startBackfill: () => startBackfill(clock),
    finished,
    async backfill() {
      const started = await startBackfill(clock);
      assert.equal(started.status, "started", "The backfill starts.");
      assert.equal(await finished(started.subjectId), "succeeded");
      return started.subjectId;
    },
    [Symbol.asyncDispose]: () => stack.disposeAsync(),
  };
}
