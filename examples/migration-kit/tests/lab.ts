import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { cp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { validateClockifyManifest } from "@apet97/clockify-addon-sdk";
import {
  serve,
  type RunningAddon,
} from "@apet97/clockify-addon-sdk/runtime/node";
import {
  firstRow,
  sql,
  type SqlDatabase,
} from "@apet97/clockify-addon-sdk/stores/sql";
import { createSqliteDatabase } from "@apet97/clockify-addon-sdk/stores/sqlite";
import { refusalLog } from "@apet97/clockify-addon-sdk/testing";
import {
  outsideReceiver,
  type OutsideCall,
} from "@apet97/clockify-addon-sdk/testing";
import {
  emulateAddon,
  type AddonEmulator,
  type EmulateAddonOptions,
} from "@apet97/clockify115-testkit/addon";
import { addon as builtAddon } from "../src/generated/addon.js";
import { tokenCodec } from "../src/generated/codec.js";
import { metadata } from "../src/generated/operations.js";
import type { Receipt } from "../src/lib/rows.js";
import type { Migration } from "../src/lib/store.js";
import expected from "../manifest.json" with { type: "json" };

const PARENT_ORIGIN = "https://app.clockify.me";
/** The emulator's owner, who installs the add-on. */
export const OWNER = {
  id: "000000000000000000000002",
  email: "mock@example.com",
};
/** The other member. */
export const MEMBER = {
  id: "0000000000000000000000b2",
  name: "Other User",
  email: "other@example.com",
};
/** The twin's public project. */
export const PUBLIC_PROJECT = {
  id: "000000000000000000000a03",
  name: "Public Project",
};
/** A private project with both people as members, so both can have a rate in it. */
export const JOINED_PROJECT = {
  id: "000000000000000000000a01",
  name: "Joined Project",
};
const PUMP_MS = 500;
const POLLS = 4_000;
const POLL_MS = 5;
export const LEASE_MS = 120_000;
export const JOB_OPTIONS = {
  leaseMs: LEASE_MS,
  renewIntervalMs: 100,
  shutdownWaitMs: 200,
};

const manifest = (() => {
  const validated = validateClockifyManifest(expected);
  assert.ok(validated.ok, "The generated manifest is valid.");
  return validated.value;
})();

export type Addon = typeof builtAddon;

/**
 * Copy `src` into a folder beside the example (so its packages resolve), change the one place
 * `from` appears in `file` to `to`, and load the changed add-on. Disposing deletes the copy.
 */
export async function plantedAddon(
  file: string,
  from: string,
  to: string,
): Promise<{ readonly addon: Addon } & AsyncDisposable> {
  const copy = join(import.meta.dirname, "..", ".planted", crypto.randomUUID());
  const remove = () => rm(copy, { recursive: true, force: true });
  try {
    await cp(join(import.meta.dirname, "../src"), join(copy, "src"), {
      recursive: true,
    });
    const path = join(copy, "src", file);
    const source = await readFile(path, "utf8");
    assert.equal(source.split(from).length, 2, `${file}: ${from}`);
    await writeFile(path, source.replace(from, to));
    const { addon } = (await import(
      pathToFileURL(join(copy, "src/generated/addon.ts")).href
    )) as { addon: Addon };
    return { addon, [Symbol.asyncDispose]: remove };
  } catch (error) {
    await remove();
    throw error;
  }
}

/** What the page sends when a person presses its button with this action: the hidden fields of the form. */
function pressed(page: string, action: string): object {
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

export interface Reply {
  readonly status: string;
  readonly code?: string;
  readonly message?: string;
  readonly digest?: string;
  readonly subjectId?: string;
  readonly [key: string]: unknown;
}

export interface Lab extends AsyncDisposable {
  readonly clock: AddonEmulator;
  readonly server: RunningAddon;
  /** Start another add-on process on the same database. Requests go to the newest process. */
  boot(transport?: Transport): Promise<RunningAddon>;
  post(path: string, body?: object): Promise<Reply>;
  /** The HTML of the page that an admin opens now. */
  page(): Promise<string>;
  /**
   * Press the button with this action, on the page as it is now or on this page that a person still has open. `typed`
   * holds the fields that the person fills in.
   */
  press(
    path: "/actions/start" | "/actions/close" | "/actions/mapping",
    seen?: string,
    typed?: object,
  ): Promise<Reply>;
  migration(): Promise<Migration | undefined>;
  /** The SDK row outcome of each source entry, by row key. */
  receipts(): Promise<Map<string, Pick<Receipt, "state"> & { marker: string }>>;
  /** Wait until a job of the migration has ended and released its lease. */
  settled(subjectId: string): Promise<Migration>;
  /** Read, preview and start, and wait for the import to end. */
  importAll(read: object): Promise<Migration>;
  /** Run the final check and wait for it. */
  check(): Promise<Migration>;
}

export interface LabOptions {
  readonly addon?: Addon;
  readonly emulator?: Omit<EmulateAddonOptions, "manifest" | "handler">;
  readonly transport?: Transport;
  /** Harvest responses by path, for the fake Harvest. */
  readonly harvest?: FakeHarvest;
}

/** A fake Harvest API v2 that pages its lists as Harvest does. */
export interface FakeHarvest {
  readonly users: readonly object[];
  readonly projects: readonly object[];
  readonly time_entries: readonly object[];
  /** Every request the fake received. */
  readonly requests?: OutsideCall[];
}

export function harvestResponse(
  fake: FakeHarvest,
  call: OutsideCall,
): Response {
  fake.requests?.push(call);
  if (call.headers.get("authorization") !== "Bearer harvest-token")
    return new Response("{}", { status: 401 });
  const url = new URL(call.path, "https://api.harvestapp.com");
  const key = url.pathname.split("/").at(-1) as
    "users" | "projects" | "time_entries";
  const list = fake[key];
  if (!Array.isArray(list)) return new Response("{}", { status: 404 });
  const page = Number(url.searchParams.get("page") ?? 1);
  const per = Math.min(Number(url.searchParams.get("per_page") ?? 100), 3);
  const items = list.slice((page - 1) * per, page * per);
  return Response.json({
    [key]: items,
    next_page: page * per < list.length ? page + 1 : null,
  });
}

/** One stored value of the add-on's `ctx.storage`. */
async function storedValue<T>(
  db: SqlDatabase,
  collection: string,
  itemKey: string,
) {
  const row = await firstRow(
    db,
    sql(
      "SELECT value_json FROM clockify_addon_data WHERE collection = ? AND item_key = ?",
      [collection, itemKey],
    ),
  );
  return row ? (JSON.parse(String(row.value_json)) as T) : undefined;
}

/** What waiting for a job needs: the database, the running add-on and a way to let time pass. */
export interface JobHost {
  readonly db: SqlDatabase;
  readonly identity: { readonly workspaceId: string; readonly addonId: string };
  addon(): RunningAddon["addon"];
  /** Let a little time pass, for retries that wait. */
  pump(): Promise<void>;
}

/** Wait until a job of the migration has ended and released its lease, and return the open migration. */
export async function settledJob(
  host: JobHost,
  subjectId: string,
): Promise<Migration> {
  for (let poll = 0; poll < POLLS; poll++) {
    const subject = await host
      .addon()
      .jobs.forInstallation(host.identity, () =>
        Promise.reject(new Error("A status read needs no client.")),
      )
      .status(subjectId);
    const released =
      subject?.status === "unowned" &&
      subject.state !== "idle" &&
      !(await firstRow(
        host.db,
        sql("SELECT owner FROM clockify_job_leases WHERE generation = ?", [
          subject.generation,
        ]),
      ));
    if (released) {
      const migration = await storedValue<Migration>(
        host.db,
        "migration",
        "open",
      );
      assert.ok(migration, "The migration is open.");
      return migration;
    }
    await host.pump();
    await delay(POLL_MS);
  }
  assert.fail(`The job of ${subjectId} did not settle.`);
}

export async function lab(options: LabOptions = {}): Promise<Lab> {
  const stack = new AsyncDisposableStack();
  const directory = mkdtempSync(join(tmpdir(), "migration-kit-"));
  stack.defer(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, "addon.sqlite");
  const outside = await outsideReceiver(metadata.outside);
  stack.defer(() => outside.close());
  const { harvest } = options;
  if (harvest) outside.answer = (call) => harvestResponse(harvest, call);
  let running: RunningAddon | undefined;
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
  // Every request of the add-on passes here, also one of a transport: a request that the twin refuses gets a warning.
  Object.assign(clock, { fetch: refusalLog().watch(clock.fetch) });
  const db = createSqliteDatabase(file);
  stack.defer(() => db.close());
  const key = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString(
    "base64",
  );
  async function boot(transport?: Transport) {
    running = await serve(options.addon ?? builtAddon, {
      env: outside.variables,
      port: 0,
      publicOrigin: manifest.baseUrl,
      parentOrigin: PARENT_ORIGIN,
      publicKey: clock.publicKeyPem,
      fetch: transport ? transport(clock) : clock.fetch,
      databasePath: file,
      codec: tokenCodec(key),
      schedule: "manual",
      now: () => clock.now(),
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
  async function post(path: string, body: object = {}) {
    const response = await clock.sendFromComponent(path, {
      method: "POST",
      body,
      role: "admin",
    });
    assert.equal(response.status, 200, path);
    return (await response.json()) as Reply;
  }
  const page = async () => {
    const response = await clock.sendComponent("/components/migrate", {
      role: "admin",
    });
    assert.equal(response.status, 200);
    return response.text();
  };
  const settled = (subjectId: string) =>
    settledJob(
      {
        db,
        identity: { workspaceId: clock.workspaceId, addonId: clock.addonId },
        addon() {
          assert.ok(running);
          return running.addon;
        },
        pump: () => clock.advance(PUMP_MS),
      },
      subjectId,
    );
  return {
    clock,
    get server() {
      assert.ok(running);
      return running;
    },
    boot,
    post,
    page,
    press: async (path, seen, typed) =>
      post(path, { ...pressed(seen ?? (await page()), path), ...typed }),
    migration: () => storedValue<Migration>(db, "migration", "open"),
    async receipts() {
      const rows = await db.run(
        sql(
          "SELECT row_key, status, marker FROM clockify_job_rows WHERE row_key LIKE 'entry:%'",
        ),
      );
      return new Map(
        rows.map((row) => [
          String(row.row_key),
          {
            state: String(row.status) as Receipt["state"],
            marker: String(row.marker),
          },
        ]),
      );
    },
    settled,
    async importAll(read) {
      const reply = await post("/actions/read", read);
      assert.equal(reply.status, "read", JSON.stringify(reply));
      const preview = await post("/actions/preview");
      assert.equal(preview.status, "previewed", JSON.stringify(preview));
      assert.deepEqual(preview.blockers, []);
      const started = await post(
        "/actions/start",
        pressed(await page(), "/actions/start"),
      );
      assert.equal(started.status, "started", JSON.stringify(started));
      return settled(String(started.subjectId));
    },
    async check() {
      const started = await post("/actions/reconcile");
      assert.equal(started.status, "started", JSON.stringify(started));
      return settled(String(started.subjectId));
    },
    [Symbol.asyncDispose]: () => stack.disposeAsync(),
  };
}

/** The twin's entries with this description. */
export function entriesNamed(
  clock: Pick<AddonEmulator, "state">,
  description: string,
) {
  return clock.state.entries.filter(
    (entry) => entry.description === description,
  );
}

/** Each named row exists exactly once in the twin. */
export function assertEachOnce(clock: AddonEmulator, names: readonly string[]) {
  for (const name of names)
    assert.equal(entriesNamed(clock, name).length, 1, name);
}

/**
 * The first day of the source data. The Harvest rules skip a row dated the day of the read or later, and the read's
 * clock is Clockify's, so the day lies before every date a checkInvariants seed chooses (the earliest is 2026-03-08).
 */
const DAY = Date.parse("2026-02-02T00:00:00Z");
const FIRST_DAY = new Date(DAY).toISOString().slice(0, 10);
const MINUTE = 60_000;

/**
 * What one source row must become in Clockify, stated by the test data itself and not derived from any adapter or the
 * engine: the person, the instants, the project by name, the billable flag and, for a billable row, the hourly rate.
 */
export interface SourceFact {
  readonly name: string;
  readonly userId: string;
  readonly start: number;
  readonly end: number;
  readonly project: string | null;
  readonly billable: boolean;
  readonly hourlyCents: number | null;
}

const instant = (ms: number) =>
  new Date(ms).toISOString().replace(".000Z", "Z");

/** The zone's offset from UTC at an instant, in ms, computed here rather than by the add-on. */
function offsetIn(ms: number, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(ms);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((item) => item.type === type)?.value);
  return (
    Date.UTC(
      part("year"),
      part("month") - 1,
      part("day"),
      part("hour"),
      part("minute"),
    ) -
    Math.floor(ms / MINUTE) * MINUTE
  );
}

/** "2026-02-02 09:00": the wall clock of an instant in a zone, without an offset. */
function wallText(ms: number, timeZone: string) {
  return new Date(ms + offsetIn(ms, timeZone))
    .toISOString()
    .slice(0, 16)
    .replace("T", " ");
}

/** The instant of a wall-clock minute of a day in a zone. */
function zonedMinute(day: string, minutes: number, timeZone: string) {
  const guess = Date.parse(`${day}T00:00:00Z`) + minutes * MINUTE;
  return guess - offsetIn(guess - offsetIn(guess, timeZone), timeZone);
}

/**
 * Rows of the CSV adapter: the owner's own time without a project, and the other member's time, which is billable on the
 * joined project and not billable on the public one. No two billable rows have the same rate.
 */
export function csvRows(
  count: number,
  prefix = "Row",
  /** Source IDs start with this. Receipts carry across migrations by source ID, so another import needs another. */
  idPrefix = "c",
  /** The import's zone. Every third row gives its times as wall clock in it, without an offset. */
  timeZone = "UTC",
): { csv: string; names: string[]; facts: SourceFact[] } {
  const names: string[] = [];
  const facts: SourceFact[] = [];
  const lines = [
    "id,person,email,project,notes,start,end,billable,billable_rate",
  ];
  for (let index = 0; index < count; index++) {
    const start = DAY + index * 3_600_000;
    const end = start + (20 + 8 * (index % 5)) * MINUTE;
    const name = `${prefix} ${index + 1}`;
    const own = index % 2 === 0;
    const hourlyCents = index % 4 === 1 ? 4_000 + 250 * index : null;
    const project = own
      ? null
      : (hourlyCents === null ? PUBLIC_PROJECT : JOINED_PROJECT).name;
    names.push(name);
    facts.push({
      name,
      userId: own ? OWNER.id : MEMBER.id,
      start,
      end,
      project,
      billable: hourlyCents !== null,
      hourlyCents,
    });
    const time = (ms: number) =>
      index % 3 === 1 ? wallText(ms, timeZone) : instant(ms);
    lines.push(
      own
        ? `${idPrefix}${index + 1},Mock User,${OWNER.email},,${name},${time(start)},${time(end)},no,`
        : `${idPrefix}${index + 1},Other User,${MEMBER.email},${project},${name},${time(start)},${time(end)},${hourlyCents === null ? "no," : `yes,${hourlyCents / 100}`}`,
    );
  }
  return { csv: lines.join("\n") + "\n", names, facts };
}

/** A fake Harvest account: the other member's time on a project the import creates and on the public project, plus rows the Harvest rules skip. */
export function harvestAccount(
  count: number,
  prefix = "Harvest",
  /** The first time entry ID. Receipts carry across migrations by source ID, so another import needs another. */
  firstId = 1000,
  /** The zone the import reads Harvest's days in. */
  timeZone = "UTC",
): FakeHarvest & { names: string[]; facts: SourceFact[] } {
  const names: string[] = [];
  const facts: SourceFact[] = [];
  const entries: object[] = [];
  for (let index = 0; index < count; index++) {
    const name = `${prefix} ${index + 1}`;
    names.push(name);
    const internal = index % 2 === 0;
    // The Harvest migrator's rule: rows without a start time run back to back from 09:00 in the chosen zone.
    const day = new Date(DAY + Math.floor(index / 4) * 86_400_000)
      .toISOString()
      .slice(0, 10);
    const start = zonedMinute(day, 9 * 60 + (index % 4) * 45, timeZone);
    facts.push({
      name,
      userId: MEMBER.id,
      start,
      end: start + 45 * MINUTE,
      project: internal ? "Internal" : PUBLIC_PROJECT.name,
      billable: false,
      hourlyCents: null,
    });
    entries.push({
      id: firstId + index,
      spent_date: day,
      hours: 0.76,
      rounded_hours: 0.75,
      notes: name,
      is_running: false,
      billable: false,
      billable_rate: null,
      cost_rate: null,
      started_time: null,
      user: { id: 2 },
      project: { id: internal ? 10 : 20 },
    });
  }
  entries.push(
    {
      id: 9001,
      spent_date: FIRST_DAY,
      hours: -1,
      rounded_hours: -1,
      billable: false,
      user: { id: 1 },
      project: { id: 10 },
    },
    {
      id: 9002,
      spent_date: FIRST_DAY,
      hours: 1,
      rounded_hours: 1,
      is_running: true,
      billable: false,
      user: { id: 1 },
      project: { id: 10 },
    },
  );
  return {
    names,
    facts,
    requests: [],
    users: [
      { id: 1, first_name: "Mock", last_name: "User", email: OWNER.email },
      { id: 2, first_name: "Other", last_name: "User", email: MEMBER.email },
    ],
    projects: [
      { id: 10, name: "Internal", code: null, client: null },
      { id: 20, name: PUBLIC_PROJECT.name, code: null, client: null },
    ],
    time_entries: entries,
  };
}
