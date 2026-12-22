import assert from "node:assert/strict";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import type { TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { validateClockifyManifest } from "@apet97/clockify-addon-sdk";
import { redefineAddon } from "@apet97/clockify-addon-sdk/define";
import { serve } from "@apet97/clockify-addon-sdk/runtime/node";
import { createPostgresDatabase } from "@apet97/clockify-addon-sdk/stores/postgres";
import {
  sql,
  type SqlDatabase,
  type SqlStatement,
} from "@apet97/clockify-addon-sdk/stores/sql";
import { createSqliteDatabase } from "@apet97/clockify-addon-sdk/stores/sqlite";
import { refusalLog } from "@apet97/clockify-addon-sdk/testing";
import {
  emulateAddon,
  type AddonEmulator,
} from "@apet97/clockify115-testkit/addon";
import { emulatorSettings } from "@apet97/clockify115-testkit/emulator";
import { Pool } from "pg";
import expected from "../manifest.json" with { type: "json" };
import { addon } from "../src/generated/addon.js";
import { tokenCodec } from "../src/generated/codec.js";
import { alerts, budgets } from "../src/lib/budgets.js";

export const stores = ["sqlite", "postgres"] as const;
export const SITE = "00000000000000000000a001";
export const APP = "00000000000000000000a002";
export const OTHER = "00000000000000000000a003";
export const DOCS = "00000000000000000000a004";
export const SECRET = "a-signing-secret-of-thirty-two-characters";
export const HOUR = 3_600_000;
const JOB_POLLS = 500;
const POLL_MS = 10;

const validated = validateClockifyManifest(expected);
assert.ok(validated.ok);
const manifest = validated.value;

/** A project with an optional manual time estimate in hours and money estimate in cents, both without a reset. */
function project(
  id: string,
  name: string,
  estimates: { readonly hours?: number; readonly cents?: number } = {},
) {
  return {
    id,
    name,
    clientId: "",
    billable: true,
    public: true,
    archived: false,
    color: "#03a9f4",
    template: false,
    ...(estimates.hours !== undefined && {
      timeEstimate: {
        active: true,
        estimate: `PT${estimates.hours}H`,
        includeNonBillable: true,
        type: "MANUAL",
      },
    }),
    ...(estimates.cents !== undefined && {
      budgetEstimate: {
        active: true,
        estimate: estimates.cents,
        includeExpenses: false,
        type: "MANUAL",
      },
    }),
  };
}

const second = (instant: number) =>
  new Date(Math.floor(instant / 1000) * 1000).toISOString();

/** A finished entry as Clockify records it, `hours` long from `start`, in whole seconds. Rates are in cents per hour. */
export function entry(
  id: string,
  projectId: string,
  start: number,
  hours: number,
  rate = 0,
) {
  return {
    id,
    projectId,
    billable: true,
    type: "REGULAR",
    isLocked: false,
    hourlyRate: { amount: rate, currency: "USD" },
    costRate: { amount: 0, currency: "USD" },
    timeInterval: {
      start: second(start),
      end: second(Math.floor(start / 1000) * 1000 + hours * HOUR),
    },
  };
}

/** A timer that runs on a project since `start`. */
export function running(id: string, projectId: string, start: number) {
  return {
    id,
    projectId,
    billable: true,
    type: "REGULAR",
    isLocked: false,
    hourlyRate: { amount: 0, currency: "USD" },
    costRate: { amount: 0, currency: "USD" },
    timeInterval: { start: second(start), end: null },
  };
}

type Payload = ReturnType<typeof entry> | ReturnType<typeof running>;

async function receiver(t: TestContext) {
  const received: { headers: IncomingHttpHeaders; body: string }[] = [];
  const state = { status: 204 };
  const server = createServer((request, response) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => (body += chunk));
    request.on("end", () => {
      received.push({ headers: request.headers, body });
      response.writeHead(state.status).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const { port } = server.address() as AddressInfo;
  return { origin: `http://127.0.0.1:${port}`, received, state };
}

/**
 * Answer a detailed report without the running timers. Clockify does not list them there, and the emulator has no
 * recording of a report while a timer runs.
 */
function withoutTimers(clock: AddonEmulator, next: typeof fetch): typeof fetch {
  const { entries } = clock.state as unknown as {
    entries: Payload[];
  };
  return async (input, init) => {
    const request = new Request(input, init);
    if (!request.url.endsWith("/reports/detailed")) return next(request);
    const held = [...entries];
    const finished = held.filter(({ timeInterval: { end } }) => end !== null);
    entries.splice(0, entries.length, ...finished);
    try {
      return await next(request);
    } finally {
      entries.splice(0, entries.length, ...held);
    }
  };
}

function withoutRates(clock: AddonEmulator): typeof fetch {
  const report = `${clock.reportsUrl}/workspaces/${clock.workspaceId}/reports/detailed`;
  return async (input, init) => {
    const request = new Request(input, init);
    if (request.method === "POST" && request.url === report) {
      const { amountShown } = (await request.clone().json()) as {
        amountShown?: unknown;
      };
      if (amountShown !== "HIDE_AMOUNT")
        return Response.json(
          { code: 403, message: "Forbidden" },
          { status: 403 },
        );
    }
    return clock.fetch(request);
  };
}

async function open(store: (typeof stores)[number]): Promise<{
  readonly db: SqlDatabase;
  readonly close: () => Promise<void>;
}> {
  if (store === "sqlite")
    return {
      db: createSqliteDatabase(":memory:"),
      close: () => Promise.resolve(),
    };
  const url = process.env.CLOCKIFY_TEST_POSTGRES_URL;
  assert.ok(url, "Set CLOCKIFY_TEST_POSTGRES_URL to a test database.");
  const pool = new Pool({ connectionString: url });
  const schema = "budget_alerts_" + crypto.randomUUID().replaceAll("-", "");
  await pool.query("CREATE SCHEMA " + schema);
  return {
    db: createPostgresDatabase(pool, { schema }),
    close: async () => {
      await pool.query("DROP SCHEMA " + schema + " CASCADE");
      await pool.end();
    },
  };
}

/**
 * Run the add-on in one store against an emulated workspace: Site has a 10 h time budget, Docs a 4 h time budget,
 * App a $1,000 money budget and Other none. Alerts go to a local receiver.
 */
export async function lab(
  t: TestContext,
  store: (typeof stores)[number],
  options: {
    readonly entries?: readonly Payload[];
    /**
     * Answer 403 to a detailed report with amounts, as Clockify does for a role that may not see rates. The emulator
     * records that answer only for its one-minute control report.
     */
    readonly amountsForbidden?: boolean;
    /** Install the release whose last migration is `from`, store what it kept, and update to this version. */
    readonly upgrade?: {
      readonly from: number;
      readonly stored: (site: {
        readonly workspaceId: string;
      }) => readonly SqlStatement[];
    };
  } = {},
) {
  const { db, close } = await open(store);
  const inbox = await receiver(t);
  const clock = emulateAddon({
    manifest,
    role: "owner",
    now: new Date().toISOString(),
    settings: emulatorSettings(),
    seed: {
      projects: [
        project(SITE, "Site", { hours: 10 }),
        project(APP, "App", { cents: 100_000 }),
        project(OTHER, "Other"),
        project(DOCS, "Docs", { hours: 4 }),
      ],
      entries: options.entries ?? [],
    },
    handler: (request) =>
      fetch(server.url + request.url.slice(manifest.baseUrl.length), request),
  });
  t.after(() => clock.close());
  // Every request of the add-on passes here, also one of a transport: a request that the twin refuses gets a warning.
  Object.assign(clock, { fetch: refusalLog().watch(clock.fetch) });
  let overlap: (() => Promise<void>) | undefined;
  const answer = withoutTimers(
    clock,
    options.amountsForbidden ? withoutRates(clock) : clock.fetch,
  );
  const clockify: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    if (request.url.endsWith("/reports/detailed")) {
      const meanwhile = overlap;
      overlap = undefined;
      await meanwhile?.();
    }
    return answer(request);
  };
  const codec = tokenCodec(
    Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64"),
  );
  /** Start the add-on on the tables of the release whose last migration is `release`. */
  const start = (release = Infinity): ReturnType<typeof serve> =>
    serve(
      redefineAddon(addon, {
        store,
        migrations: addon.definition.migrations?.filter(
          ({ version }) => version <= release,
        ),
      }),
      {
        env: { OUTSIDE_LOCAL_ORIGIN: inbox.origin },
        port: 0,
        publicOrigin: manifest.baseUrl,
        parentOrigin: "https://app.clockify.me",
        publicKey: clock.publicKeyPem,
        fetch: clockify,
        db,
        codec,
        schedule: "manual",
      },
    );
  let server = await start(options.upgrade?.from);
  t.after(() => server.close());
  t.after(close);
  assert.ok((await clock.sendLifecycle("INSTALLED")).ok);
  if (options.upgrade) {
    await db.atomic(options.upgrade.stored(clock));
    await server.close();
    server = await start();
  }
  const jobs = server.addon.jobs.forInstallation(
    { workspaceId: clock.workspaceId, addonId: clock.addonId },
    () => Promise.reject(new Error("A status read needs no Clockify client.")),
  );

  async function settled(subjectId: string, state = "succeeded") {
    let subject = await jobs.status(subjectId);
    for (
      let poll = 0;
      poll < JOB_POLLS && subject?.status !== "unowned";
      poll++
    ) {
      await delay(POLL_MS);
      subject = await jobs.status(subjectId);
    }
    assert.equal(subject?.state, state, subjectId);
  }

  async function action(path: string, body: unknown) {
    const response = await clock.sendFromComponent(path, {
      method: "POST",
      body,
    });
    return {
      status: response.status,
      body: (await response.json()) as Record<string, unknown>,
    };
  }

  const state = clock.state as unknown as {
    entries: Readonly<Record<string, unknown>>[];
  };
  function apply(payload: Payload, present: boolean) {
    const at = state.entries.findIndex(({ id }) => id === payload.id);
    if (at >= 0) state.entries.splice(at, 1);
    if (present)
      state.entries.push({
        ...payload,
        workspaceId: clock.workspaceId,
        userId: clock.userId,
        description: null,
      });
  }

  async function send(event: string, payload: Payload, status = 204) {
    const { timeInterval, ...rest } = payload;
    const delivery = await clock.sendWebhook(event, {
      ...rest,
      description: null,
      userId: clock.userId,
      workspaceId: clock.workspaceId,
      isLocked: false,
      hourlyRate: null,
      costRate: null,
      customFieldValues: [],
      project: { id: payload.projectId, clientId: "" },
      timeInterval: {
        ...timeInterval,
        duration:
          timeInterval.end === null
            ? null
            : `PT${(Date.parse(timeInterval.end) - Date.parse(timeInterval.start)) / 1000}S`,
      },
    });
    assert.equal(delivery.status, status, event);
  }

  return {
    clock,
    db,
    inbox,
    action,
    settled,
    /** Save the settings and wait for the recompute that the save starts. */
    async configure(values: Readonly<Record<string, string>> = {}) {
      const saved = await action("/actions/configure", {
        thresholds: "50, 80, 100",
        destination: inbox.origin + "/alerts",
        secret: SECRET,
        timeZone: "UTC",
        ...values,
      });
      assert.equal(saved.status, 200, JSON.stringify(saved.body));
      const started = saved.body.recompute as { subjectId: string };
      await settled(started.subjectId);
    },
    /** Start a recompute and wait until it ends in `state`. */
    async recompute(state = "succeeded") {
      const started = await action("/actions/recompute", {});
      assert.equal(started.body.status, "started");
      await settled(String(started.body.subjectId), state);
    },
    /**
     * Change an entry in Clockify and deliver its event. `late` delivers an event without the change, after Clockify
     * has moved on, and `change` makes a change whose event never arrives.
     */
    async deliver(event: string, payload: Payload) {
      apply(payload, event !== "TIME_ENTRY_DELETED");
      await send(event, payload);
    },
    late: send,
    change: apply,
    /** Let something happen while the add-on waits for its next detailed report. */
    meanwhile(work: () => Promise<void>) {
      overlap = work;
    },
    /** Wait until no alert waits for its delivery job, and return the alerts, oldest first. */
    async alerts() {
      for (let poll = 0; poll < JOB_POLLS; poll++) {
        const list = await alerts(db, clock.workspaceId);
        if (list.every(({ delivery }) => delivery !== "pending"))
          return list.reverse();
        await delay(POLL_MS);
      }
      throw new Error("An alert is still waiting for its delivery.");
    },
    budgets: () => budgets(db, clock.workspaceId),
    tables: async () =>
      Object.fromEntries(
        await Promise.all(
          ["config", "budgets", "time_entries", "thresholds", "alerts"].map(
            async (table) =>
              [
                table,
                (await db.run(sql(`SELECT * FROM ${table}`))).length,
              ] as const,
          ),
        ),
      ),
  };
}
