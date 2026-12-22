import assert from "node:assert/strict";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { validateClockifyManifest } from "@apet97/clockify-addon-sdk";
import {
  defineAddon,
  type AddonInstance,
  type CompiledAddon,
  type EntryType,
} from "@apet97/clockify-addon-sdk/define";
import { createPostgresDatabase } from "@apet97/clockify-addon-sdk/stores/postgres";
import { sql, type SqlDatabase } from "@apet97/clockify-addon-sdk/stores/sql";
import { createSqliteDatabase } from "@apet97/clockify-addon-sdk/stores/sqlite";
import { refusalLog } from "@apet97/clockify-addon-sdk/testing";
import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import { Pool } from "pg";
import expected from "../manifest.json" with { type: "json" };
import { addon as shipped } from "../src/generated/addon.js";
import { tokenCodec } from "../src/generated/codec.js";
import type { People } from "../src/lib/people.js";
import { PERIODS, type Period } from "../src/lib/periods.js";

const validated = validateClockifyManifest(expected);
assert.ok(validated.ok);
const manifest = validated.value;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** The emulator's own user, who installs the add-on. An admin, but no duty. */
const OWNER = "000000000000000000000002";
export const MANAGER = "0000000000000000000000d1";
export const MANAGER2 = "0000000000000000000000d2";
export const PAYROLL = "0000000000000000000000d3";
export const OUTSIDER = "0000000000000000000000d4";
export const WORKER = "0000000000000000000000d5";
export const WORKER2 = "0000000000000000000000d6";
const PEOPLE = [OWNER, MANAGER, MANAGER2, PAYROLL, OUTSIDER, WORKER, WORKER2];
const WORKERS = [WORKER, WORKER2, MANAGER];

/** Two ended weeks with time. */
export const WEEKS = ["2026-11-23", "2026-11-30"] as const;
const PROJECT = "0000000000000000000000f1";

export const NAMES: Record<string, string> = {
  [MANAGER]: "Mina Manager",
  [MANAGER2]: "Milo Manager",
  [PAYROLL]: "Pat Payroll",
  [OUTSIDER]: "Oli Outsider",
  [WORKER]: "Wes Worker",
  [WORKER2]: "Wren Worker",
};

function user(id: string) {
  const name = NAMES[id] ?? id;
  return {
    id,
    name,
    email: `${name.split(" ")[0]?.toLowerCase()}@example.com`,
    status: "ACTIVE",
    roles: [],
    // The emulator lists the active people only when it knows who is active in its workspace.
    memberships: [
      {
        userId: id,
        targetId: "000000000000000000000001",
        membershipType: "WORKSPACE",
        membershipStatus: "ACTIVE",
      },
    ],
    settings: { timeZone: "UTC", weekStart: "MONDAY" },
  };
}

let entrySequence = 0;
/** A finished entry on a day of a week, from 09:00 UTC unless `from` names another hour. Payroll pays billable and non-billable time alike. */
export function entry(
  userId: string,
  week: string,
  day: number,
  hours: number,
  billable = true,
  from = 9,
) {
  const start = Date.parse(`${week}T00:00:00Z`) + day * DAY + from * HOUR;
  entrySequence++;
  return {
    id: `0000000000000000e${String(entrySequence).padStart(7, "0")}`,
    description: `Work ${entrySequence}`,
    userId,
    projectId: PROJECT,
    billable,
    type: "REGULAR" as EntryType,
    timeInterval: {
      start: new Date(start).toISOString(),
      end: new Date(start + hours * HOUR).toISOString(),
      duration: Number.isInteger(hours) ? `PT${hours}H` : `PT${hours * 60}M`,
    },
  };
}

/** What the payroll system did with one request. */
export interface Received {
  readonly key: string | undefined;
  readonly batchId: string;
  readonly start: string;
  readonly digest: string;
  /** The lines of the batch, as the payroll system received them. */
  readonly lines: readonly SentLine[];
  /** The whole JSON body, as the payroll system received it, so every field can be compared. */
  readonly body: Readonly<Record<string, unknown>>;
  readonly committed: boolean;
}

/** One person's line in a received batch. */
export interface SentLine {
  readonly userId: unknown;
  readonly name: unknown;
  readonly seconds: unknown;
}

/** fail-before answers 503 without keeping the batch, fail-after keeps it and answers 503, drop-after keeps it and closes the connection, refuse answers 400, hang-after keeps it and never answers. */
export type SinkFault =
  "fail-before" | "fail-after" | "drop-after" | "refuse" | "hang-after";

/**
 * An isolated payroll system on a loopback port. It keeps every batch that it commits, does not deduplicate
 * them, and answers GET /batches/<id> with 200 or 404.
 */
export async function payrollSink() {
  const received: Received[] = [];
  const committed = new Map<string, unknown>();
  const faults: SinkFault[] = [];
  let hung: (() => void) | undefined;
  const held = new Set<ServerResponse>();
  const server = createServer((request, response) => {
    const id = /^\/batches\/([0-9a-f]+)$/.exec(request.url ?? "")?.[1];
    if (request.method === "GET" && id) {
      response.writeHead(committed.has(id) ? 200 : 404).end();
      return;
    }
    if (request.method !== "POST" || request.url !== "/batches") {
      response.writeHead(404).end();
      return;
    }
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString()) as {
        batchId: string;
        period: { start: string; end: string };
        digest: string;
        lines?: SentLine[];
      } & Record<string, unknown>;
      const fault = faults.shift();
      const commit = fault !== "fail-before" && fault !== "refuse";
      received.push({
        key: request.headers["idempotency-key"] as string | undefined,
        batchId: body.batchId,
        start: body.period.start,
        digest: body.digest,
        lines: body.lines ?? [],
        body,
        committed: commit,
      });
      if (commit) committed.set(body.batchId, body);
      switch (fault) {
        case "fail-before":
        case "fail-after":
          response.writeHead(503).end();
          return;
        case "refuse":
          response.writeHead(400).end();
          return;
        case "drop-after":
          request.socket.destroy();
          return;
        case "hang-after":
          held.add(response);
          hung?.();
          return;
        case undefined:
          response.writeHead(201).end();
      }
    });
  });
  server.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url: `${origin}/batches`,
    origin,
    received,
    committed,
    faults,
    /** Resolves when a hang-after request has been kept. */
    hang: () => new Promise<void>((resolve) => (hung = resolve)),
    /** Committed batches by period start. The payroll system does not deduplicate. */
    commitsOf(start: string) {
      return received.filter((item) => item.start === start && item.committed)
        .length;
    },
    async close() {
      for (const response of held) response.socket?.destroy();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
export type Sink = Awaited<ReturnType<typeof payrollSink>>;

export type Store = "sqlite" | "postgres";

async function open(
  store: Store,
): Promise<{ db: SqlDatabase; close: () => Promise<void> }> {
  if (store === "sqlite") {
    const db = createSqliteDatabase(":memory:");
    return { db, close: async () => db.close() };
  }
  const url = process.env.CLOCKIFY_TEST_POSTGRES_URL;
  assert.ok(url, "Set CLOCKIFY_TEST_POSTGRES_URL to a test database.");
  const pool = new Pool({ connectionString: url });
  const schema = "approval_payroll_" + crypto.randomUUID().replaceAll("-", "");
  try {
    await pool.query("CREATE SCHEMA " + schema);
  } catch (error) {
    await pool.end();
    throw error;
  }
  return {
    db: createPostgresDatabase(pool, { schema }),
    close: async () => {
      await pool.query("DROP SCHEMA " + schema + " CASCADE");
      await pool.end();
    },
  };
}

/** The twin's options: the people, two weeks of each worker's time and any extra entries, without rate limits. */
export function payrollTwin(
  extra: readonly ReturnType<typeof entry>[] = [],
  /** The weeks that hold the time. They must have ended on Clockify's clock, or nobody can prepare them. */
  weeks: readonly string[] = WEEKS,
) {
  return {
    rateLimit: false,
    seed: {
      users: PEOPLE.filter((id) => id !== OWNER).map(user),
      entries: [
        ...weeks.flatMap((week) => [
          ...WORKERS.flatMap((id) => [
            entry(id, week, 0, 8),
            // Non-billable time is paid too, so a line that counts only billable time shows.
            entry(id, week, 2, 8, false),
          ]),
          // Sunday's time belongs to the week, so a week cut short or run on to the next Monday shows.
          entry(WORKER2, week, 6, 3),
        ]),
        ...extra,
      ],
    },
  } as const;
}

type Clock = ReturnType<typeof emulateAddon>;
type Identity = { readonly workspaceId: string; readonly addonId: string };

/** Act as a person from the add-on's page. */
export async function actAs(
  clock: Pick<Clock, "sendFromComponent">,
  userId: string,
  path: string,
  body: Record<string, unknown> = {},
) {
  const response = await clock.sendFromComponent(path, {
    method: "POST",
    body,
    user: userId,
    role: userId === OWNER ? "owner" : "member",
  });
  return {
    status: response.status,
    body: (await response.json()) as { ok?: boolean; message?: string },
  };
}

/** Save the settings as the owner, from the settings form. */
export async function configure(
  clock: Pick<Clock, "sendFromComponent">,
  config: People,
) {
  const body: Record<string, unknown> = { destination: config.destination };
  for (const id of PEOPLE) {
    body[`manager-${id}`] = config.managers.includes(id);
    body[`payroll-${id}`] = config.payroll.includes(id);
  }
  const response = await clock.sendFromComponent("/actions/save", {
    method: "POST",
    body,
  });
  assert.equal(response.status, 200, await response.clone().text());
}

/** The add-on's stored weeks and the job runs they started, read from its database. */
export function stored(
  db: SqlDatabase,
  identity: Identity,
  app: () => AddonInstance,
) {
  const data = () =>
    app().jobs.forInstallation(identity, () =>
      Promise.reject(new Error("A status read needs no Clockify client.")),
    );
  const periods = async (): Promise<Period[]> => {
    const rows = await db.run(
      sql(
        "SELECT value_json FROM clockify_addon_data WHERE workspace_id = ? AND addon_id = ? AND collection = ? ORDER BY item_key",
        [identity.workspaceId, identity.addonId, PERIODS],
      ),
    );
    return rows.map((row) => JSON.parse(String(row.value_json)) as Period);
  };
  return {
    /** Every stored period. */
    periods,
    async period(start: string): Promise<Period | undefined> {
      return (await periods()).find((period) => period.start === start);
    },
    /** Wait until no job run of the installation is open. */
    async idle(limitMs = 20_000) {
      const until = Date.now() + limitMs;
      for (;;) {
        const subjects = await Promise.all(
          (await periods()).flatMap((value) => [
            data().status(`prepare-${value.start}-${value.preparation}`),
            ...(value.attempts
              ? [data().status(`export-${value.start}-${value.attempts}`)]
              : []),
          ]),
        );
        if (
          subjects.every((subject) => !subject || subject.status === "unowned")
        )
          return;
        assert.ok(Date.now() < until, "The jobs did not finish.");
        await delay(5);
      }
    },
  };
}

/** Clockify's side: change an entry and deliver the event, as Clockify would. */
export function timeIn(clock: Pick<Clock, "state" | "sendWebhook">) {
  const entries = () =>
    (clock.state as unknown as { entries: ReturnType<typeof entry>[] }).entries;
  const deliver = async (event: string, payload: object, key?: string) => {
    const response = await clock.sendWebhook(
      event,
      {
        ...payload,
        isLocked: false,
        hourlyRate: null,
        costRate: null,
        customFieldValues: [],
      },
      key === undefined ? {} : { idempotencyKey: key },
    );
    return response.status;
  };
  return {
    entries,
    deliver,
    /** Change an entry in Clockify and tell the add-on, unless the delivery is lost. */
    async edit(
      entryId: string,
      change: (current: ReturnType<typeof entry>) => ReturnType<typeof entry>,
      { deliver: send = true } = {},
    ) {
      const all = entries();
      const index = all.findIndex(({ id }) => id === entryId);
      assert.ok(index >= 0, entryId);
      all[index] = change(all[index]!);
      return send ? deliver("TIME_ENTRY_UPDATED", all[index]!) : undefined;
    },
  };
}

export interface LabOptions {
  readonly store?: Store;
  readonly addon?: CompiledAddon;
  /** Extra entries. Each worker has 8 hours on two days of each week by default. */
  readonly entries?: readonly ReturnType<typeof entry>[];
  readonly people?: Partial<People>;
  /** Leases in milliseconds for the job runs. Short leases let a restarted process take over sooner. */
  readonly leaseMs?: number;
  /** The time zone of the owner, who installs the add-on. UTC by default. */
  readonly timeZone?: string;
}

/** The add-on, the Clockify twin, the payroll sink and helpers to act as each person. */
export async function lab(options: LabOptions = {}) {
  const stack = new AsyncDisposableStack();
  try {
    return await assemble(stack, options);
  } catch (error) {
    // A setup step that throws (no test database, say) must not leave the sink or the twin listening.
    await stack.disposeAsync();
    throw error;
  }
}

async function assemble(stack: AsyncDisposableStack, options: LabOptions) {
  const store = options.store ?? "sqlite";
  const sink = await payrollSink();
  stack.defer(() => sink.close());
  const storage = await open(store);
  stack.defer(() => storage.close());
  const addon =
    options.addon ??
    (store === "sqlite"
      ? shipped
      : // @ts-expect-error The spec fixes the store type to SQLite. The test runs the same handlers on PostgreSQL.
        defineAddon({ ...shipped.definition, store }));
  const errors: string[] = [];
  let app: AddonInstance | undefined;
  const clock = emulateAddon({
    manifest,
    ...payrollTwin(options.entries),
    ...(options.timeZone && { timeZone: options.timeZone }),
    handler: (request) => {
      assert.ok(app, "The add-on is running.");
      return app.fetchHandler(request);
    },
  });
  stack.defer(() => clock.close());
  const codec = tokenCodec(
    Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64"),
  );
  let offset = 0;
  function boot(): Promise<AddonInstance> {
    return addon.instantiate({
      parentOrigin: "https://app.clockify.me",
      publicKey: clock.publicKeyPem,
      fetch: refusalLog().watch(clock.fetch),
      db: storage.db,
      codec,
      variables: { OUTSIDE_LOCAL_ORIGIN: sink.origin },
      now: () => Date.now() + offset,
      jobOptions: options.leaseMs
        ? { leaseMs: options.leaseMs, renewIntervalMs: options.leaseMs / 4 }
        : undefined,
      onError: (error, context) =>
        errors.push(
          `${context.source}: ${error instanceof Error ? error.message : String(error)}`,
        ),
    } as Parameters<CompiledAddon["instantiate"]>[0]);
  }
  app = await boot();
  stack.defer(() => app?.shutdown());
  assert.ok((await clock.sendLifecycle("INSTALLED")).ok);
  const identity = { workspaceId: clock.workspaceId, addonId: clock.addonId };
  const instance = () => {
    assert.ok(app);
    return app;
  };
  const records = stored(storage.db, identity, instance);
  const time = timeIn(clock);
  const act = (userId: string, path: string, body?: Record<string, unknown>) =>
    actAs(clock, userId, path, body);

  const lab = {
    clock,
    sink,
    errors,
    db: storage.db,
    identity,
    get app() {
      return instance();
    },
    async [Symbol.asyncDispose]() {
      await stack.disposeAsync();
    },
    act,
    /** Save the settings as the owner, from the settings form. */
    configure: (people: Partial<People> = {}) =>
      configure(clock, {
        managers: [MANAGER, MANAGER2],
        payroll: [PAYROLL],
        destination: sink.url,
        ...options.people,
        ...people,
      }),
    ...records,
    /** Run the hourly jobs an hour later than the last run, and wait for the work they start. */
    async hourly() {
      offset += HOUR;
      const outcomes = await instance().runSchedules({
        now: Date.now() + offset,
      });
      for (const outcome of outcomes)
        if (outcome.status === "started") await outcome.completion;
      await lab.idle();
    },
    /** Stop the process without waiting and start another on the same database, later by a lease. */
    async restart(laterMs: number) {
      const previous = app;
      app = undefined;
      void previous?.shutdown();
      offset += laterMs;
      app = await boot();
    },
    ...time,
    /** Take one week from prepared to confirmed, as the people who may. */
    async throughConfirm(start: string) {
      assert.equal(
        (await act(MANAGER, "/actions/prepare", { period: start })).status,
        200,
      );
      await lab.idle();
      const prepared = await lab.period(start);
      assert.equal(prepared?.stage, "open");
      assert.equal(
        (
          await act(MANAGER, "/actions/approve", {
            period: start,
            digest: prepared.digest,
          })
        ).status,
        200,
      );
      const confirmed = await act(PAYROLL, "/actions/confirm", {
        period: start,
        digest: prepared.digest,
      });
      assert.equal(confirmed.status, 200, confirmed.body.message);
    },
  };
  return lab;
}
export type Lab = Awaited<ReturnType<typeof lab>>;

/**
 * The week approved by MANAGER2, then an hour added to a worker's entry and delivered, then prepared again,
 * re-approved by MANAGER and confirmed by PAYROLL. The batch must name MANAGER, who approved the lines it carries, not MANAGER2, whose
 * approval the change superseded.
 */
export async function checkReapprovalByAnotherManager(
  world: Lab,
  start: string,
) {
  assert.equal(
    (await world.act(MANAGER, "/actions/prepare", { period: start })).status,
    200,
  );
  await world.idle();
  const first = (await world.period(start))!;
  assert.equal(
    (
      await world.act(MANAGER2, "/actions/approve", {
        period: start,
        digest: first.digest,
      })
    ).status,
    200,
  );
  const target = world
    .entries()
    .find(
      ({ userId, timeInterval }) =>
        userId === WORKER && timeInterval.start.startsWith(start),
    );
  assert.ok(target);
  await world.edit(target.id, (entry) => ({
    ...entry,
    timeInterval: {
      ...entry.timeInterval,
      end: new Date(Date.parse(entry.timeInterval.end) + HOUR).toISOString(),
    },
  }));
  assert.equal((await world.period(start))?.stage, "changed");
  assert.equal(
    (await world.act(MANAGER, "/actions/prepare", { period: start })).status,
    200,
  );
  await world.idle();
  const changed = (await world.period(start))!;
  assert.equal(changed.stage, "open");
  assert.notEqual(changed.digest, first.digest);
  for (const [who, path] of [
    [MANAGER, "/actions/approve"],
    [PAYROLL, "/actions/confirm"],
  ] as const) {
    const answer = await world.act(who, path, {
      period: start,
      digest: changed.digest,
    });
    assert.equal(answer.status, 200, answer.body.message);
  }
  await world.idle();
  assert.equal((await world.period(start))?.stage, "exported");
  const [sent] = world.sink.received;
  assert.ok(sent);
  assert.equal(sent.digest, changed.digest);
  assert.equal(sent.body.approvedBy, MANAGER);
  assert.equal(sent.body.confirmedBy, PAYROLL);
}
