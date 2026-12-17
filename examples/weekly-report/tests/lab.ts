import assert from "node:assert/strict";
import { createHmac, timingSafeEqual } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type IncomingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateClockifyManifest } from "@apet97/clockify-addon-sdk";
import { defineAddon } from "@apet97/clockify-addon-sdk/define";
import {
  serve,
  type RunningAddon,
} from "@apet97/clockify-addon-sdk/runtime/node";
import { createPostgresDatabase } from "@apet97/clockify-addon-sdk/stores/postgres";
import {
  sql,
  type SqlDatabase,
  type SqlRow,
} from "@apet97/clockify-addon-sdk/stores/sql";
import { createSqliteDatabase } from "@apet97/clockify-addon-sdk/stores/sqlite";
import {
  emulateAddon,
  type AddonEmulator,
  type EmulateAddonOptions,
} from "@apet97/clockify115-testkit/addon";
import { Pool } from "pg";
import { addon } from "../src/generated/addon.js";
import { tokenCodec } from "../src/generated/codec.js";
import {
  ID_HEADER,
  LOCAL_ORIGIN_VARIABLE,
  SIGNATURE_HEADER,
} from "../src/lib/delivery.js";
import expected from "../manifest.json" with { type: "json" };

const PARENT_ORIGIN = "https://app.clockify.me";
const WORKSPACE = "000000000000000000000001";
const TOKEN_TTL_S = 60 * 86_400;
/** The owner of the emulated workspace, who installs the add-on. */
export const OWNER = "000000000000000000000002";
/** The other member of the emulated workspace. */
export const MEMBER = "0000000000000000000000b2";
/** The projects of the emulated workspace. */
export const PROJECTS = {
  joined: "000000000000000000000a01",
  hidden: "000000000000000000000a02",
  public: "000000000000000000000a03",
} as const;
/** One hour in milliseconds. */
export const HOUR_MS = 3_600_000;
/** Monday 2026-12-14 at 10:00 in Tokyo: one hour after the report of the week from Sunday 2026-12-06 is due. */
export const MONDAY = "2026-12-14T01:00:00Z";
/** The settings that send the report each Monday at 09:00 in Tokyo. */
export const TOKYO = {
  day: "Monday",
  hour: 9,
  timeZone: "Asia/Tokyo",
  projects: "",
};

export const manifest = (() => {
  const validated = validateClockifyManifest(expected);
  assert.ok(validated.ok, "The generated manifest is valid.");
  return validated.value;
})();

export const stores = ["sqlite", "postgres"] as const;
export type Store = (typeof stores)[number];

const addons = {
  sqlite: addon,
  // @ts-expect-error The spec fixes the store type to SQLite. The test runs the same handlers on PostgreSQL.
  postgres: defineAddon({ ...addon.definition, store: "postgres" }),
};

function postgresUrl(): string {
  const url = process.env.CLOCKIFY_TEST_POSTGRES_URL;
  assert.ok(
    url,
    "Set CLOCKIFY_TEST_POSTGRES_URL to an isolated test database.",
  );
  return url;
}

async function storage(store: Store) {
  switch (store) {
    case "sqlite": {
      const directory = mkdtempSync(join(tmpdir(), "weekly-report-"));
      return {
        location: join(directory, "addon.sqlite"),
        [Symbol.asyncDispose]: async () =>
          rmSync(directory, { recursive: true, force: true }),
      };
    }
    case "postgres": {
      const pool = new Pool({ connectionString: postgresUrl() });
      const location =
        "weekly_report_" + crypto.randomUUID().replaceAll("-", "");
      await pool.query("CREATE SCHEMA " + location);
      return {
        location,
        [Symbol.asyncDispose]: async () => {
          await pool.query("DROP SCHEMA " + location + " CASCADE");
          await pool.end();
        },
      };
    }
  }
}

function openDatabase(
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

let entryNumber = 0;

/** A finished time entry in the emulated workspace. Billable entries use the hourly rate in cents of USD. */
export function entry(input: {
  readonly userId: string;
  readonly projectId: string | null;
  readonly start: string;
  readonly end: string;
  readonly rate?: number;
  readonly description?: string | null;
}) {
  const usd = (amount: number) => ({ amount, currency: "USD" });
  const seconds = (Date.parse(input.end) - Date.parse(input.start)) / 1000;
  return {
    id: "00000000000000000000" + (0xe000 + ++entryNumber).toString(16),
    description: input.description === undefined ? "Work" : input.description,
    userId: input.userId,
    workspaceId: WORKSPACE,
    projectId: input.projectId,
    taskId: null,
    tagIds: [],
    billable: input.rate !== undefined,
    type: "REGULAR",
    isLocked: false,
    customFieldValues: [],
    kioskId: null,
    hourlyRate: usd(input.rate ?? 0),
    costRate: usd(0),
    timeInterval: {
      start: input.start,
      end: input.end,
      duration: `PT${seconds}S`,
    },
  };
}

/**
 * The time of the week from Sunday 2026-12-06 in Tokyo, from 2026-12-05T15:00Z to 2026-12-12T15:00Z, and one entry
 * just outside each end. In total 25200 seconds, 19800 of them billable, and 360.00 USD.
 */
export function weekEntries() {
  return [
    entry({
      userId: OWNER,
      projectId: PROJECTS.hidden,
      start: "2026-12-05T15:30:00Z",
      end: "2026-12-05T16:00:00Z",
      rate: 2000,
    }),
    entry({
      userId: OWNER,
      projectId: PROJECTS.joined,
      start: "2026-12-07T00:00:00Z",
      end: "2026-12-07T02:00:00Z",
      rate: 10000,
    }),
    entry({
      userId: OWNER,
      projectId: PROJECTS.public,
      start: "2026-12-08T01:00:00Z",
      end: "2026-12-08T02:00:00Z",
    }),
    entry({
      userId: MEMBER,
      projectId: PROJECTS.joined,
      start: "2026-12-09T00:00:00Z",
      end: "2026-12-09T03:00:00Z",
      rate: 5000,
    }),
    entry({
      userId: MEMBER,
      projectId: null,
      start: "2026-12-10T05:00:00Z",
      end: "2026-12-10T05:30:00Z",
      description: null,
    }),
    entry({
      userId: OWNER,
      projectId: PROJECTS.joined,
      start: "2026-12-05T14:00:00Z",
      end: "2026-12-05T14:30:00Z",
      rate: 10000,
    }),
    entry({
      userId: OWNER,
      projectId: PROJECTS.joined,
      start: "2026-12-12T15:30:00Z",
      end: "2026-12-12T16:00:00Z",
      rate: 10000,
    }),
  ];
}

/** One request that the receiver got. */
export interface Received {
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
}

/** How the receiver answers one request: with an HTTP status, or by closing the connection. */
export type Answer = number | "drop";

/** A local HTTP server that stands for the webhook URL. */
export interface Receiver extends AsyncDisposable {
  readonly url: string;
  readonly received: readonly Received[];
  /** Answer the next requests in this order. After the list it answers 200. */
  answer(...answers: Answer[]): void;
}

async function receiver(): Promise<Receiver> {
  const received: Received[] = [];
  const answers: Answer[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      received.push({
        headers: request.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      });
      const answer = answers.shift() ?? 200;
      if (answer === "drop") request.socket.destroy();
      else response.writeHead(answer).end();
    });
  });
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return {
    url: `http://127.0.0.1:${address.port}/reports`,
    received,
    answer: (...next) => answers.push(...next),
    [Symbol.asyncDispose]: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/** Wrap the add-on's Clockify transport. */
export type Transport = (clock: AddonEmulator) => typeof fetch;

/** The outcome of one scheduled run in one process. */
export interface Run {
  readonly status: string;
  readonly reason?: string;
  readonly result?: unknown;
  readonly error?: string;
}

export interface Lab extends AsyncDisposable {
  readonly clock: AddonEmulator;
  /** The test's own connection to the add-on's store. */
  readonly db: SqlDatabase;
  readonly receiver: Receiver;
  readonly servers: readonly RunningAddon[];
  /** Start another add-on process on the same store. Requests from Clockify go to the newest process. */
  boot(transport?: Transport): Promise<RunningAddon>;
  /** Post the settings form. */
  save(body: object): Promise<{ code: number; body: unknown }>;
  /** Run the due scheduled jobs in each process at once and wait for them. */
  run(): Promise<Run[]>;
  page(path?: string, timezone?: string): Promise<string>;
  /** The stored weeks, oldest first. */
  weeks(): Promise<readonly SqlRow[]>;
}

type Seed = NonNullable<EmulateAddonOptions["seed"]>;

export interface LabOptions {
  readonly store: Store;
  readonly entries?: Seed["entries"];
  readonly projects?: Seed["projects"];
  readonly transport?: Transport;
}

/** Run the add-on in this process against the emulator, on Monday 2026-12-14 at 10:00 in Tokyo. */
export async function lab(options: LabOptions): Promise<Lab> {
  const stack = new AsyncDisposableStack();
  const location = stack.use(await storage(options.store));
  const open = () => {
    const db = openDatabase(options.store, location.location);
    stack.defer(() => db.close());
    return db;
  };
  const db = open();
  const target = stack.use(await receiver());
  const previous = process.env[LOCAL_ORIGIN_VARIABLE];
  process.env[LOCAL_ORIGIN_VARIABLE] = new URL(target.url).origin;
  stack.defer(() => {
    if (previous === undefined) delete process.env[LOCAL_ORIGIN_VARIABLE];
    else process.env[LOCAL_ORIGIN_VARIABLE] = previous;
  });
  const servers: RunningAddon[] = [];
  const clock = emulateAddon({
    manifest,
    role: "owner",
    now: MONDAY,
    tokenTtlSeconds: TOKEN_TTL_S,
    seed: {
      entries: [...(options.entries ?? weekEntries())],
      projects: [...(options.projects ?? [])],
    },
    handler: (request) => {
      const newest = servers.at(-1);
      assert.ok(newest, "The add-on is running.");
      return fetch(
        newest.url + request.url.slice(manifest.baseUrl.length),
        request,
      );
    },
  });
  stack.defer(() => clock.close());
  const key = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString(
    "base64",
  );
  async function boot(transport?: Transport) {
    const server = await serve(addons[options.store], {
      env: {},
      port: 0,
      publicOrigin: manifest.baseUrl,
      parentOrigin: PARENT_ORIGIN,
      publicKey: clock.publicKeyPem,
      fetch: transport ? transport(clock) : clock.fetch,
      db: open(),
      codec: tokenCodec(key),
      schedule: "manual",
      now: () => clock.now(),
    });
    servers.push(server);
    stack.defer(() => server.close());
    return server;
  }
  await boot(options.transport);
  const installed = await clock.sendLifecycle("INSTALLED");
  assert.ok(installed.ok, "INSTALLED is accepted.");
  return {
    clock,
    db,
    receiver: target,
    servers,
    boot,
    async save(body) {
      const response = await clock.sendFromComponent("/actions/save", {
        method: "POST",
        body,
        role: "admin",
      });
      return { code: response.status, body: await response.json() };
    },
    async run() {
      const outcomes = (
        await Promise.all(servers.map((server) => server.addon.runSchedules()))
      ).flat();
      return Promise.all(
        outcomes.map(async (outcome) => {
          if (outcome.status !== "started")
            return { status: outcome.status, reason: outcome.reason };
          const completion = await outcome.completion;
          return {
            status: completion.status,
            ...("result" in completion && { result: completion.result }),
            ...("error" in completion && { error: completion.error }),
          };
        }),
      );
    },
    async page(path = "/components/reports", timezone?: string) {
      const response = await clock.sendComponent(path, {
        role: "admin",
        ...(timezone && { timezone }),
      });
      assert.equal(response.status, 200, path);
      return response.text();
    },
    async weeks() {
      return db.run(
        sql(
          "SELECT first_day, status, attempts, refusal, problem, delivery, sends, delivery_problem, summary FROM weekly_reports WHERE workspace_id = ? ORDER BY first_day",
          [clock.workspaceId],
        ),
      );
    },
    [Symbol.asyncDispose]: () => stack.disposeAsync(),
  };
}

/** The signing secret that the settings page shows. */
export function secretOf(page: string): string {
  const secret = /<input[^>]* id="save-secret"[^>]* value="([^"]*)"/.exec(
    page,
  )?.[1];
  assert.ok(secret, "The settings page shows the signing secret.");
  return secret;
}

/** Check the signature header of a received report with the secret. */
export function assertSigned(received: Received, secret: string) {
  const header = received.headers[SIGNATURE_HEADER];
  assert.equal(typeof header, "string");
  const match = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(String(header));
  assert.ok(match, `The signature header has the documented form: ${header}`);
  const [, timestamp = "", mac = ""] = match;
  const expected = createHmac("sha256", secret)
    .update(`${timestamp}.${received.body}`)
    .digest();
  assert.ok(timingSafeEqual(Buffer.from(mac, "hex"), expected));
  assert.equal(received.headers["content-type"], "application/json");
  assert.equal(
    received.headers[ID_HEADER],
    (JSON.parse(received.body) as { reportId: string }).reportId,
  );
}

/** The path of the detailed report request. */
export const isReport = (request: Request) =>
  request.method === "POST" &&
  new URL(request.url).pathname.endsWith("/reports/detailed");

/** A transport that answers the matching requests with a Clockify 403 and this message, and counts them. */
export function refusing(
  matches: (request: Request) => Promise<boolean> | boolean,
  message: string,
): Transport & { readonly refused: () => number } {
  let refused = 0;
  const transport: Transport = (clock) => async (input, init) => {
    const request = new Request(input, init);
    if (await matches(request.clone())) {
      refused++;
      return Response.json({ code: 403, message }, { status: 403 });
    }
    return clock.fetch(request);
  };
  return Object.assign(transport, { refused: () => refused });
}

/** A transport that answers the first detailed report request with this answer. */
export const firstReport =
  (answer: () => Response): Transport =>
  (clock) => {
    let answered = false;
    return async (input, init) => {
      const request = new Request(input, init);
      if (!answered && isReport(request)) {
        answered = true;
        return answer();
      }
      return clock.fetch(request);
    };
  };
