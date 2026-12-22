import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { validateClockifyManifest } from "@apet97/clockify-addon-sdk";
import { redefineAddon } from "@apet97/clockify-addon-sdk/define";
import { serve } from "@apet97/clockify-addon-sdk/runtime/node";
import { createPostgresDatabase } from "@apet97/clockify-addon-sdk/stores/postgres";
import { createSqliteDatabase } from "@apet97/clockify-addon-sdk/stores/sqlite";
import type {
  SqlDatabase,
  SqlStatement,
} from "@apet97/clockify-addon-sdk/stores/sql";
import { refusalLog } from "@apet97/clockify-addon-sdk/testing";
import {
  emulateAddon,
  type AddonEmulator,
  type EmulateAddonOptions,
} from "@apet97/clockify115-testkit/addon";
import { emulatorSettings } from "@apet97/clockify115-testkit/emulator";
import { dayIn } from "@apet97/clockify115-sdk/dates";
import { Pool } from "pg";
import expected from "../manifest.json" with { type: "json" };
import { addon } from "../src/generated/addon.js";
import { tokenCodec } from "../src/generated/codec.js";
import { calendarOf } from "../src/lib/periods.js";
import { summaries } from "../src/lib/retainers.js";

export const stores = ["sqlite", "postgres"] as const;
export const CLIENT = "00000000000000000000c001";
export const SITE = "00000000000000000000a001";
export const APP = "00000000000000000000a002";
export const OTHER = "00000000000000000000a003";
export const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const JOB_POLLS = 500;
const POLL_MS = 10;

const validated = validateClockifyManifest(expected);
assert.ok(validated.ok);
const manifest = validated.value;
const project = (id: string, name: string, clientId: string) => ({
  id,
  name,
  clientId,
  billable: true,
  public: true,
  archived: false,
  color: "#03a9f4",
  template: false,
});

const second = (instant: number) =>
  new Date(Math.floor(instant / 1000) * 1000).toISOString();

/** A finished or running entry as Clockify records it, in whole seconds. Rates are in cents per hour. */
export function entry(
  id: string,
  projectId: string | null,
  start: number,
  end: number | null,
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
      end: end === null ? null : second(end),
    },
  };
}

/**
 * Answer a detailed report without the running timers. Clockify does not list them there, and the emulator has no
 * recording of a report while a timer runs.
 */
function withoutTimers(clock: AddonEmulator, next: typeof fetch): typeof fetch {
  const { entries } = clock.state as unknown as {
    entries: ReturnType<typeof entry>[];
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
  const schema = "retainer_pace_" + crypto.randomUUID().replaceAll("-", "");
  await pool.query("CREATE SCHEMA " + schema);
  return {
    db: createPostgresDatabase(pool, { schema }),
    close: async () => {
      await pool.query("DROP SCHEMA " + schema + " CASCADE");
      await pool.end();
    },
  };
}

/** Run the add-on in one store against an emulated workspace that has client Acme with two projects. */
export async function lab(
  t: TestContext,
  store: (typeof stores)[number],
  options: Pick<EmulateAddonOptions, "settings"> & {
    readonly entries?: readonly ReturnType<typeof entry>[];
    /**
     * Answer 403 to a detailed report with amounts, as Clockify does for a role that may not see rates. The emulator
     * records that answer only for its one-minute control report.
     */
    readonly amountsForbidden?: boolean;
    /** Send the add-on's requests to Clockify another way, for example to hold one back. */
    readonly transport?: (clock: AddonEmulator) => typeof fetch;
    /** Wrap the store that the add-on uses. The test's own `db` stays unwrapped. */
    readonly wrap?: (db: SqlDatabase) => SqlDatabase;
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
  const clock = emulateAddon({
    manifest,
    role: "owner",
    now: new Date().toISOString(),
    settings: options.settings ?? emulatorSettings(),
    seed: {
      clients: [{ id: CLIENT, name: "Acme" }],
      projects: [
        project(SITE, "Acme site", CLIENT),
        project(APP, "Acme app", CLIENT),
        project(OTHER, "Internal", ""),
      ],
      entries: options.entries ?? [],
    },
    handler: (request) =>
      fetch(server.url + request.url.slice(manifest.baseUrl.length), request),
  });
  t.after(() => clock.close());
  // Every request of the add-on passes here, also one of a transport: a request that the twin refuses gets a warning.
  Object.assign(clock, { fetch: refusalLog().watch(clock.fetch) });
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
        env: {},
        port: 0,
        publicOrigin: manifest.baseUrl,
        parentOrigin: "https://app.clockify.me",
        publicKey: clock.publicKeyPem,
        fetch: withoutTimers(
          clock,
          options.amountsForbidden
            ? withoutRates(clock)
            : (options.transport?.(clock) ?? clock.fetch),
        ),
        db: options.wrap ? options.wrap(db) : db,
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
  function apply(payload: ReturnType<typeof entry>, present: boolean) {
    const at = state.entries.findIndex(({ id }) => id === payload.id);
    if (at >= 0) state.entries.splice(at, 1);
    if (present)
      state.entries.push({
        ...payload,
        workspaceId: clock.workspaceId,
        userId: clock.userId,
        description: "",
      });
  }

  async function send(
    event: string,
    payload: ReturnType<typeof entry>,
    status = 204,
  ) {
    const { timeInterval, ...rest } = payload;
    const end = timeInterval.end;
    const delivery = await clock.sendWebhook(event, {
      ...rest,
      description: "",
      userId: clock.userId,
      workspaceId: clock.workspaceId,
      isLocked: false,
      hourlyRate: null,
      costRate: null,
      customFieldValues: [],
      project: {
        id: payload.projectId,
        clientId: payload.projectId === OTHER ? "" : CLIENT,
      },
      timeInterval: {
        ...timeInterval,
        duration:
          end === null
            ? null
            : `PT${(Date.parse(end) - Date.parse(timeInterval.start)) / 1000}S`,
      },
    });
    assert.equal(delivery.status, status, event);
  }

  return {
    clock,
    db,
    action,
    /** Save a retainer and wait for the reconciliation that the save starts. */
    async save(body: Readonly<Record<string, unknown>>) {
      const saved = await action("/actions/save", {
        hours: 40,
        period: "days",
        days: 30,
        startDay: dayIn(Date.now() - 10 * DAY, "UTC"),
        timeZone: "UTC",
        rollover: "none",
        ...body,
      });
      assert.equal(saved.status, 200, JSON.stringify(saved.body));
      const started = saved.body.reconcile as {
        status: string;
        subjectId: string;
      };
      assert.equal(started.status, "started");
      await settled(started.subjectId);
      return saved.body;
    },
    /** Start the projection's job and wait until it ends in `state`. */
    async reconcile(state = "succeeded") {
      const started = await action("/actions/reconcile", {});
      assert.equal(started.body.status, "started");
      await settled(String(started.body.subjectId), state);
    },
    /**
     * Change an entry in Clockify and deliver its event. `late` delivers an event without the change, after Clockify
     * has moved on, and `change` makes a change whose event never arrives.
     */
    async deliver(event: string, payload: ReturnType<typeof entry>) {
      apply(payload, event !== "TIME_ENTRY_DELETED");
      await send(event, payload);
    },
    late: send,
    change: apply,
    async totals() {
      return summaries(
        db,
        clock.workspaceId,
        calendarOf(clock.settings),
        Date.now(),
      );
    },
  };
}
