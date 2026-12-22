import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { validateClockifyManifest } from "@apet97/clockify-addon-sdk";
import { redefineAddon } from "@apet97/clockify-addon-sdk/define";
import {
  serve,
  type RunningAddon,
} from "@apet97/clockify-addon-sdk/runtime/node";
import { createPostgresDatabase } from "@apet97/clockify-addon-sdk/stores/postgres";
import {
  firstRow,
  sql,
  type SqlDatabase,
  type SqlStatement,
} from "@apet97/clockify-addon-sdk/stores/sql";
import { createSqliteDatabase } from "@apet97/clockify-addon-sdk/stores/sqlite";
import { refusalLog } from "@apet97/clockify-addon-sdk/testing";
import {
  emulateAddon,
  type AddonEmulator,
  type EmulateAddonOptions,
} from "@apet97/clockify115-testkit/addon";
import { Pool } from "pg";
import { addon } from "../src/generated/addon.js";
import { tokenCodec } from "../src/generated/codec.js";
import expected from "../manifest.json" with { type: "json" };

const PARENT_ORIGIN = "https://app.clockify.me";
/** The emulator's default owner, who installs the add-on. */
export const OWNER = {
  id: "000000000000000000000002",
  email: "mock@example.com",
};
/** The other member of the emulated workspace. */
export const MEMBER = { id: "0000000000000000000000b2", name: "Other User" };
const PUMP_MS = 500;
/**
 * The most virtual time in one step of the import job. The clock runs 50 times faster than real time, so without this
 * limit a slow database uses up the time in which the job looks for an entry.
 *
 * The job gives a row up when a look ends 35 s or more after the lost send, and tests hide the entry from two looks. So
 * look 2 has to end earlier on every machine. An entry is due 5 s after the last look, and a waiting step can end just
 * before that, so a look can begin 5 s and one more step later. With 4 s, the send ends by 4 s, look 1 runs from 13 to
 * 17 s and look 2 from 26 to 30 s at the latest. With 6 s, look 2 can end at 40 s, and with 10 s at 60 s.
 */
const STEP_MS = 4_000;
/** The import job reads the status at the start of each step. It writes the status before it waits for the last time. */
const STEP_STARTS = [
  "SELECT status FROM csv_imports",
  "UPDATE csv_imports SET status",
];
const POLLS = 2_000;
const POLL_MS = 10;
/** The job lease in virtual time. Leases renew often in real time, because the status polls move the clock fast. */
export const LEASE_MS = 120_000;
export const JOB_OPTIONS = {
  leaseMs: LEASE_MS,
  renewIntervalMs: 100,
  shutdownWaitMs: 200,
};

export const manifest = (() => {
  const validated = validateClockifyManifest(expected);
  assert.ok(validated.ok, "The generated manifest is valid.");
  return validated.value;
})();

export const stores = ["sqlite", "postgres"] as const;
export type Store = (typeof stores)[number];

/**
 * Run the same tests on each store, the stores side by side: these tests wait most of the time. The tests of one store
 * run one after the other, because a test can open 12 connections to PostgreSQL and a server takes 100.
 */
export function onEachStore(name: string, tests: (store: Store) => void) {
  describe(name, { concurrency: stores.length }, () => {
    for (const store of stores)
      describe(store, { concurrency: 1 }, () => tests(store));
  });
}

/** The same add-on on each store. The spec selects SQLite, so the PostgreSQL copy changes only the store. */
export const addons = {
  sqlite: addon,
  postgres: redefineAddon(addon, { store: "postgres" }),
};

function postgresUrl(): string {
  const url = process.env.CLOCKIFY_TEST_POSTGRES_URL;
  assert.ok(
    url,
    "Set CLOCKIFY_TEST_POSTGRES_URL to an isolated test database.",
  );
  return url;
}

/** A durable location that outlives one add-on process: a SQLite file or a PostgreSQL schema. */
export interface Storage extends AsyncDisposable {
  readonly store: Store;
  readonly location: string;
}

export async function storage(store: Store): Promise<Storage> {
  switch (store) {
    case "sqlite": {
      const directory = mkdtempSync(join(tmpdir(), "csv-import-"));
      return {
        store,
        location: join(directory, "addon.sqlite"),
        [Symbol.asyncDispose]: async () =>
          rmSync(directory, { recursive: true, force: true }),
      };
    }
    case "postgres": {
      const pool = new Pool({ connectionString: postgresUrl() });
      const location = "csv_import_" + crypto.randomUUID().replaceAll("-", "");
      await pool.query("CREATE SCHEMA " + location);
      return {
        store,
        location,
        [Symbol.asyncDispose]: async () => {
          await pool.query("DROP SCHEMA " + location + " CASCADE");
          await pool.end();
        },
      };
    }
  }
}

export function openDatabase(
  store: Store,
  location: string,
): SqlDatabase & { close(): Promise<void> | void } {
  switch (store) {
    case "sqlite":
      return createSqliteDatabase(location);
    case "postgres": {
      const pool = new Pool({ connectionString: postgresUrl() });
      return {
        ...createPostgresDatabase(pool, { schema: location }),
        close: () => pool.end(),
      };
    }
  }
}

export function secret(): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString(
    "base64",
  );
}

export interface Mapped {
  readonly id: string;
  readonly name: string;
}

export interface PreviewRow {
  readonly row: number;
  readonly outcome: "pending" | "invalid" | "exists";
  readonly problem?: string;
  readonly user?: Mapped;
  readonly project?: Mapped;
  readonly task?: Mapped;
  readonly tags?: readonly Mapped[];
  readonly start?: string;
  readonly end?: string;
  readonly billable?: boolean;
}

export interface Preview {
  readonly status: "previewed";
  readonly importId: string;
  readonly message: string;
  readonly rows: readonly PreviewRow[];
}

/** The HTTP status and the JSON body of a preview request. */
export interface PreviewReply {
  readonly code: number;
  readonly body: unknown;
}

export interface Reply {
  readonly status: string;
  readonly reason?: string;
  readonly importId?: string;
  readonly message?: string;
}

type Action = "/actions/start" | "/actions/cancel";

/** What the page sends when a person presses its first button with this action: the hidden fields of the form. */
function pressed(page: string, action: Action): object {
  const form = new RegExp(
    `<form[^>]* action="${action}"[^>]*>(.*?)</form>`,
    "s",
  ).exec(page)?.[1];
  assert.ok(form, `The page has a button for ${action}.`);
  return Object.fromEntries(
    [...form.matchAll(/ name="([^"]+)" type="hidden" value="([^"]*)"/g)].map(
      ([, name, value]) => [name, value],
    ),
  );
}

/** Wrap the add-on's Clockify transport. */
export type Transport = (clock: AddonEmulator) => typeof fetch;

export interface Lab extends AsyncDisposable {
  readonly clock: AddonEmulator;
  /** The test's own connection to the add-on's store. */
  readonly db: SqlDatabase;
  readonly server: RunningAddon;
  /** Start another add-on process on the same store. Requests from Clockify go to the newest process. */
  boot(transport?: Transport): Promise<RunningAddon>;
  /** Preview a file as the admin who installed the add-on, or as another admin with this user ID. */
  preview(csv: string, user?: string): Promise<PreviewReply>;
  /** Press the first button with this action, on the page as it is now or on this page that a person still has open. */
  action(path: Action, seen?: string): Promise<Reply>;
  /** Wait until the import job has ended and released its lease, then return the import status. */
  settled(importId: string): Promise<string>;
  page(): Promise<string>;
}

export interface LabOptions {
  readonly store: Store;
  readonly emulator?: Omit<EmulateAddonOptions, "manifest" | "handler">;
  readonly transport?: Transport;
  readonly pause?: Pause;
}

/** Run the add-on in this process against the emulator. The add-on reads the emulator's clock. */
export async function lab(options: LabOptions): Promise<Lab> {
  const stack = new AsyncDisposableStack();
  const location = stack.use(await storage(options.store));
  const open = () => {
    const db = openDatabase(options.store, location.location);
    stack.defer(() => db.close());
    return db;
  };
  const db = open();
  let running: RunningAddon | undefined;
  /** Virtual time that has passed in the current step of the import job. */
  let stepMs = 0;
  /**
   * Statements of the add-on that the database has not answered yet. The clock stands meanwhile. Otherwise statements
   * that take 0.1 s in all use up the 4 s of a step, and the job then waits forever for the second between two pages.
   */
  let unanswered = 0;
  const watched = (own: SqlDatabase): SqlDatabase => {
    const watch = (statements: readonly SqlStatement[]) => {
      if (
        statements.some(({ sql }) =>
          STEP_STARTS.some((start) => sql.startsWith(start)),
        )
      )
        stepMs = 0;
    };
    const answered = async <T>(answer: Promise<T>) => {
      unanswered++;
      try {
        return await answer;
      } finally {
        unanswered--;
      }
    };
    return {
      dialect: own.dialect,
      run: (statement) => {
        watch([statement]);
        return answered(own.run(statement));
      },
      atomic: (statements) => {
        watch(statements);
        return answered(own.atomic(statements));
      },
      ...(own.withMigrationLock && {
        withMigrationLock: own.withMigrationLock.bind(own),
      }),
    };
  };
  const clock = emulateAddon({
    manifest,
    role: "owner",
    ...options.emulator,
    handler: (request) => {
      assert.ok(running, "The add-on is running.");
      return fetch(
        running.url + request.url.slice(manifest.baseUrl.length),
        request,
      );
    },
  });
  stack.defer(() => clock.close());
  /** When the test ended. From then on nobody moves the emulator's clock. */
  let endedAt: number | undefined;
  /**
   * The add-on's clock: the emulator's, and after the test it goes on by itself, as fast as `settled` moves it. A test
   * that fails can leave an import that waits in a loop for the second between two pages. On a clock that stands, the
   * loop never ends, and its timers keep the test process alive.
   */
  const now = () =>
    clock.now() +
    (endedAt === undefined ? 0 : (Date.now() - endedAt) * (PUMP_MS / POLL_MS));
  // Every request of the add-on passes here, also one of a transport: a request that the twin refuses gets a warning.
  Object.assign(clock, { fetch: refusalLog().watch(clock.fetch) });
  const key = secret();
  async function boot(transport?: Transport) {
    running = await serve(addons[options.store], {
      env: {},
      port: 0,
      publicOrigin: manifest.baseUrl,
      parentOrigin: PARENT_ORIGIN,
      publicKey: clock.publicKeyPem,
      fetch: transport ? transport(clock) : clock.fetch,
      db: options.pause ? options.pause.wrap(watched(open())) : watched(open()),
      codec: tokenCodec(key),
      schedule: "manual",
      now,
      jobOptions: JOB_OPTIONS,
    });
    const server = running;
    stack.defer(() => server.close());
    return server;
  }
  await boot(options.transport);
  assert.ok(
    (await clock.sendLifecycle("INSTALLED")).ok,
    "INSTALLED is accepted.",
  );
  async function post(path: string, body: object, user?: string) {
    return clock.sendFromComponent(path, {
      method: "POST",
      body,
      role: "admin",
      ...(user && { user }),
    });
  }
  async function page() {
    const response = await clock.sendComponent("/components/import", {
      role: "admin",
    });
    assert.equal(response.status, 200);
    return response.text();
  }
  return {
    clock,
    db,
    get server() {
      assert.ok(running);
      return running;
    },
    boot,
    async preview(csv, user) {
      const response = await post("/actions/preview", { csv }, user);
      return { code: response.status, body: await response.json() };
    },
    async action(path, seen) {
      const response = await post(path, pressed(seen ?? (await page()), path));
      assert.equal(response.status, 200, path);
      return (await response.json()) as Reply;
    },
    async settled(importId) {
      for (let poll = 0; poll < POLLS; poll++) {
        assert.ok(running);
        const subject = await running.addon.jobs
          .forInstallation(
            { workspaceId: clock.workspaceId, addonId: clock.addonId },
            () => Promise.reject(new Error("A status read needs no client.")),
          )
          .status(importId);
        const released =
          subject?.status === "unowned" &&
          subject.state !== "idle" &&
          !(await firstRow(
            db,
            sql("SELECT owner FROM clockify_job_leases WHERE generation = ?", [
              subject.generation,
            ]),
          ));
        if (released) {
          const row = await firstRow(
            db,
            sql("SELECT status FROM csv_imports WHERE import_id = ?", [
              importId,
            ]),
          );
          return String(row?.status);
        }
        if (!unanswered && stepMs < STEP_MS) {
          stepMs += PUMP_MS;
          await clock.advance(PUMP_MS);
        }
        await delay(POLL_MS);
      }
      assert.fail(`Import ${importId} did not settle in ${POLLS} polls.`);
    },
    page,
    [Symbol.asyncDispose]: () => {
      endedAt = Date.now();
      return stack.disposeAsync();
    },
  };
}

/** Preview a file that the add-on can read. */
export async function previewed(
  run: Lab,
  text: string,
  user?: string,
): Promise<Preview> {
  const { code, body } = await run.preview(text, user);
  assert.equal(code, 200, JSON.stringify(body));
  const reply = body as Preview;
  assert.equal(reply.status, "previewed", JSON.stringify(body));
  return reply;
}

/** How long a test waits for the add-on to reach a held write or statement. */
const HOLD_WAIT_MS = 20_000;

/** Wait until the add-on reaches `stage`. After `HOLD_WAIT_MS`, fail with a message that names the stage. */
export async function reached<T>(held: Promise<T>, stage: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(
        new Error(
          `The add-on did not reach ${stage} within ${HOLD_WAIT_MS / 1_000} s.`,
        ),
      );
    }, HOLD_WAIT_MS);
  });
  try {
    return await Promise.race([held, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** A store that holds one statement of the add-on until the test releases it. */
export interface Pause {
  /** Resolves when the held statement arrives. */
  readonly held: Promise<void>;
  release(): void;
  wrap(db: SqlDatabase): SqlDatabase;
}

/** Hold the statement with this ordinal among the statements that start with `text`, counting from 1. */
export function pause(text: string, ordinal: number): Pause {
  let arrive = () => undefined as void;
  let release = () => undefined as void;
  const held = new Promise<void>((resolve) => (arrive = resolve));
  const released = new Promise<void>((resolve) => (release = resolve));
  let seen = 0;
  return {
    held,
    release: () => release(),
    wrap: (db) => {
      const hold = async (statements: readonly SqlStatement[]) => {
        for (const statement of statements)
          if (statement.sql.startsWith(text) && ++seen === ordinal) {
            arrive();
            await released;
          }
      };
      return {
        dialect: db.dialect,
        atomic: async (statements) => {
          await hold(statements);
          return db.atomic(statements);
        },
        run: async (statement) => {
          await hold([statement]);
          return db.run(statement);
        },
        ...(db.withMigrationLock && {
          withMigrationLock: db.withMigrationLock.bind(db),
        }),
      };
    },
  };
}

/** A transport that holds one time entry write until the test releases it. */
export interface Gate {
  readonly transport: Transport;
  /** Resolves when the held write arrives. */
  readonly held: Promise<void>;
  /** Send the held write to Clockify, or fail it as a lost connection does. */
  release(outcome: "forward" | "drop"): void;
}

/** Hold the write with this ordinal, counting from 1. */
export function gate(ordinal: number): Gate {
  let arrive = () => undefined as void;
  let release: Gate["release"] = () => undefined;
  const held = new Promise<void>((resolve) => (arrive = resolve));
  const released = new Promise<"forward" | "drop">(
    (resolve) => (release = resolve),
  );
  let writes = 0;
  return {
    held,
    release: (outcome) => release(outcome),
    transport: (clock) => async (input, init) => {
      const request = new Request(input, init);
      if (isEntryWrite(request) && ++writes === ordinal) {
        arrive();
        if ((await released) === "drop") throw new TypeError("fetch failed");
      }
      return clock.fetch(request);
    },
  };
}

export function isEntryWrite(request: { method: string; url: string }) {
  return (
    request.method === "POST" &&
    /\/user\/[^/]+\/time-entries$/.test(new URL(request.url).pathname)
  );
}

/** The entries in the emulated workspace with this description. */
export function entriesNamed(clock: AddonEmulator, description: string) {
  return clock.state.entries.filter(
    (entry) => entry.description === description,
  );
}

export const HEADER =
  "user,project,task,tags,description,start,end,duration,billable";
const HOUR_MS = 3_600_000;
const FIRST_START = Date.parse("2026-12-01T00:00:00Z");

/** Valid rows in the three entry shapes that the emulator records for an owner: own time without a project, another member's time on a public project, and another member's time with project, task, tag and description. */
export function validRows(count: number): string[] {
  return Array.from({ length: count }, (_, index) => {
    const start = new Date(FIRST_START + index * HOUR_MS);
    const iso = start.toISOString().replace(".000Z", "Z");
    const local = iso.slice(0, 16).replace("T", " ");
    const end = new Date(start.getTime() + 45 * 60_000)
      .toISOString()
      .replace(".000Z", "Z");
    const description = `Row ${index + 1}`;
    switch (index % 3) {
      case 0:
        return `${OWNER.email},,,,${description},${iso},${end},,no`;
      case 1:
        return `${MEMBER.name},Public Project,,,${description},${iso},,0:45,`;
      default:
        return `other@example.com,Public Project,Public Task,Mock Tag,${description},${local},,0:45,`;
    }
  });
}

export function csv(rows: readonly string[]): string {
  return [HEADER, ...rows].join("\n") + "\n";
}

/** Each row's entry exists exactly once in the workspace. */
export function assertEachOnce(clock: AddonEmulator, count: number) {
  for (let row = 1; row <= count; row++)
    assert.equal(entriesNamed(clock, `Row ${row}`).length, 1, `Row ${row}`);
}

/** The outcome of each row that the add-on stored, by row number. */
export async function outcomes(
  db: SqlDatabase,
  importId: string,
): Promise<Map<number, string>> {
  const rows = await db.run(
    sql(
      "SELECT row_number, outcome FROM csv_import_rows WHERE import_id = ? ORDER BY row_number",
      [importId],
    ),
  );
  return new Map(
    rows.map((row) => [Number(row.row_number), String(row.outcome)]),
  );
}
