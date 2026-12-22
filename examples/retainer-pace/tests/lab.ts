import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { validateClockifyManifest } from "@apet97/clockify-addon-sdk";
import { defineAddon } from "@apet97/clockify-addon-sdk/define";
import { serve } from "@apet97/clockify-addon-sdk/runtime/node";
import { createPostgresDatabase } from "@apet97/clockify-addon-sdk/stores/postgres";
import { createSqliteDatabase } from "@apet97/clockify-addon-sdk/stores/sqlite";
import type { SqlDatabase } from "@apet97/clockify-addon-sdk/stores/sql";
import {
  emulateAddon,
  type AddonEmulator,
  type EmulateAddonOptions,
} from "@apet97/clockify115-testkit/addon";
import { emulatorSettings } from "@apet97/clockify115-testkit/emulator";
import { Pool } from "pg";
import expected from "../manifest.json" with { type: "json" };
import { addon } from "../src/generated/addon.js";
import { tokenCodec } from "../src/generated/codec.js";
import { calendarOf, localDay } from "../src/lib/periods.js";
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

/** Clockify's detailed report leaves out running timers. The emulator's refuses them, so it does not see them here. */
const reportWithoutTimers =
  (clock: AddonEmulator): typeof fetch =>
  async (input, init) => {
    const request = new Request(input, init);
    if (!request.url.endsWith("/reports/detailed")) return clock.fetch(request);
    const { entries } = clock.state as unknown as {
      entries: { timeInterval: { end: string | null } }[];
    };
    const timers = entries.filter((row) => row.timeInterval.end === null);
    for (const timer of timers) entries.splice(entries.indexOf(timer), 1);
    try {
      return await clock.fetch(request);
    } finally {
      entries.push(...timers);
    }
  };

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
    /** Wrap the store that the add-on uses. The test's own `db` stays unwrapped. */
    readonly wrap?: (db: SqlDatabase) => SqlDatabase;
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
  const server = await serve(
    store === "sqlite"
      ? addon
      : // @ts-expect-error The spec fixes the store type to SQLite. The test runs the same handlers on PostgreSQL.
        defineAddon({ ...addon.definition, store }),
    {
      env: {},
      port: 0,
      publicOrigin: manifest.baseUrl,
      parentOrigin: "https://app.clockify.me",
      publicKey: clock.publicKeyPem,
      fetch: options.amountsForbidden
        ? withoutRates(clock)
        : reportWithoutTimers(clock),
      db: options.wrap ? options.wrap(db) : db,
      codec: tokenCodec(
        Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString(
          "base64",
        ),
      ),
      schedule: "manual",
    },
  );
  t.after(() => server.close());
  t.after(close);
  assert.ok((await clock.sendLifecycle("INSTALLED")).ok);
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

  async function send(event: string, payload: ReturnType<typeof entry>) {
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
    assert.equal(delivery.status, 204, event);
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
        startDay: localDay(Date.now() - 10 * DAY, "UTC"),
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
    /** Start a reconciliation and wait until it ends in `state`. */
    async reconcile(state = "succeeded") {
      const started = await action("/actions/reconcile", {});
      assert.equal(started.body.status, "started");
      await settled(String(started.body.subjectId), state);
    },
    /**
     * Change an entry in Clockify and deliver its event. `late` delivers an event without the change, after Clockify
     * has moved on, and `change` makes a change whose event never arrives. A timer stays in the emulator only while
     * its webhook is handled, because the emulator's detailed report refuses a running entry.
     */
    async deliver(event: string, payload: ReturnType<typeof entry>) {
      apply(payload, event !== "TIME_ENTRY_DELETED");
      await send(event, payload);
      if (payload.timeInterval.end === null) apply(payload, false);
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
