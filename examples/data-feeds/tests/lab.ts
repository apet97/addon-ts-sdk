import assert from "node:assert/strict";
import { validateClockifyManifest } from "@apet97/clockify-addon-sdk";
import type { CompiledAddon } from "@apet97/clockify-addon-sdk/define";
import { createSqliteDatabase } from "@apet97/clockify-addon-sdk/stores/sqlite";
import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";
import { reportQuery } from "@apet97/clockify115-sdk/report-query";
import { roundMinorUnits } from "@apet97/clockify115-sdk/domain";
import { refusalLog } from "@apet97/clockify-addon-sdk/testing";
import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import { emulatorSettings } from "@apet97/clockify115-testkit/emulator";
import expected from "../manifest.json" with { type: "json" };
import { tokenCodec } from "../src/generated/codec.js";
import {
  METRICS,
  type DataQuery,
  type MetricName,
} from "../src/lib/measure.js";

const validated = validateClockifyManifest(expected);
assert.ok(validated.ok);
const manifest = validated.value;
const parentOrigin = "https://app.clockify.me";
const HOUR = 3_600_000;

export const OWNER = "000000000000000000000002";
export const OTHER = "0000000000000000000000b2";
export const CLIENTS = ["00000000000000000000c001", "00000000000000000000c002"];
const PROJECTS = [
  "00000000000000000000a001",
  "00000000000000000000a002",
  "00000000000000000000a003",
];

/** A seeded random source: the same seed gives the same data and choices. */
export function random(seed: number) {
  let state = seed >>> 0 || 1;
  const next = () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 2 ** 32;
  };
  const int = (below: number) => Math.floor(next() * below);
  return {
    next,
    int,
    chance: (p: number) => next() < p,
    pick: <T>(items: readonly T[]): T => items[int(items.length)]!,
    subset: <T>(items: readonly T[]): T[] => {
      const chosen = items.filter(() => next() < 0.5);
      return chosen.length ? chosen : [items[int(items.length)]!];
    },
  };
}
export type Random = ReturnType<typeof random>;

const second = (instant: number) =>
  new Date(Math.floor(instant / 1000) * 1000)
    .toISOString()
    .replace(".000Z", "Z");

/** A finished entry as Clockify records it. Rates are in cents per hour; an unbilled entry has hourly rate 0. */
function entry(
  id: string,
  userId: string,
  projectId: string,
  start: number,
  seconds: number,
  billable: boolean,
  rate: number,
  costRate: number,
) {
  return {
    id,
    userId,
    projectId,
    description: null,
    billable,
    type: "REGULAR",
    isLocked: false,
    tagIds: [],
    hourlyRate: { amount: billable ? rate : 0, currency: "USD" },
    costRate: { amount: costRate, currency: "USD" },
    timeInterval: {
      start: second(start),
      end: second(start + seconds * 1000),
    },
  };
}

export type Entry = ReturnType<typeof entry>;

/** The same entries with their rates in another currency. */
export const inCurrency = (made: readonly Entry[], currency: string): Entry[] =>
  made.map((item) => ({
    ...item,
    hourlyRate: { ...item.hourlyRate, currency },
    costRate: { ...item.costRate, currency },
  }));

/** The zones the scenarios read reports in. */
export const ZONES = ["UTC", "Europe/Belgrade", "America/New_York"] as const;

/** The instant `date` begins in `zone`. */
function localMidnight(date: string, zone: string): number {
  const utc = Date.parse(date + "T00:00:00Z");
  const offset = (instant: number) => {
    const name = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      timeZoneName: "longOffset",
    })
      .formatToParts(instant)
      .find((part) => part.type === "timeZoneName")!.value;
    const [, sign, hours = "0", minutes = "0"] =
      /GMT(?:([+-])(\d\d):(\d\d))?/.exec(name) ?? [];
    return (sign === "-" ? -1 : 1) * (+hours * HOUR + +minutes * 60_000);
  };
  return utc - offset(utc - offset(utc));
}

/**
 * Random entries: most in [from, through] between 06:00 and 18:00 UTC, with at least one on the first and the last
 * day, and some well after the range. Beside those, for each zone in `zones`, one entry just before and one just after
 * local midnight at the start of the range and after its last day, so a feed that reads the range in another zone
 * counts different entries.
 */
export function entries(
  r: Random,
  from: string,
  days: number,
  zones: readonly string[] = ZONES,
): Entry[] {
  const first = Date.parse(from + "T06:00:00Z");
  const made: Entry[] = [];
  const starts = new Set<number>();
  const add = (day: number) => {
    let start: number;
    do start = first + day * 24 * HOUR + r.int(10 * 3600) * 1000;
    while (starts.has(start));
    starts.add(start);
    const billable = r.chance(0.7);
    made.push(
      entry(
        (0xe000 + made.length).toString(16).padStart(24, "0"),
        r.pick([OWNER, OTHER]),
        r.pick(PROJECTS),
        start,
        60 + r.int(2 * 3600),
        billable,
        r.pick([0, 2500, 3333, 10_000, 12_345]),
        r.pick([0, 1000, 1999]),
      ),
    );
  };
  add(0);
  add(days - 1);
  for (let i = r.int(10); i > 0; i--) add(r.int(days));
  for (let i = r.int(3); i > 0; i--) add(days + 3 + r.int(5));
  const after = new Date(Date.parse(from) + days * 24 * HOUR)
    .toISOString()
    .slice(0, 10);
  for (const zone of zones)
    for (const edge of [from, after]) {
      const midnight = localMidnight(edge, zone);
      // One entry ending in the hour before local midnight and one starting in the hour after it. Each lies within
      // 55 minutes of its own midnight, so it never crosses the range edge of another zone (an hour or more away).
      for (const offset of [-55 * 60, 1]) {
        let start: number;
        do start = midnight + (offset + r.int(25 * 60)) * 1000;
        while (starts.has(start));
        starts.add(start);
        made.push(
          entry(
            (0xe000 + made.length).toString(16).padStart(24, "0"),
            r.pick([OWNER, OTHER]),
            r.pick(PROJECTS),
            start,
            60 + r.int(25 * 60),
            true,
            r.pick([2500, 10_000, 12_345]),
            r.pick([0, 1000]),
          ),
        );
      }
    }
  return made;
}

/** The request the twin sees for a summary report. */
export type ReportRewrite = (
  body: Record<string, unknown>,
  answer: () => Promise<Response>,
) => Promise<Response>;

/** The parts of a feed run that the invariant checks use. */
export interface FeedTwin {
  /** Pull a feed URL from the add-on, optionally in another format. */
  pull(url: string, format?: "json" | "csv"): Promise<Response>;
  /** Change whether a roster member is an admin and an active member, as Clockify reports the roster to the add-on. */
  member(userId: string, change: { admin?: boolean; active?: boolean }): void;
  /** Answer the same query directly with the SDK's report query, on an unfaulted connection. */
  direct(
    query: DataQuery,
    measure: "EARNED" | "COST" | "PROFIT" | "HIDE_AMOUNT",
  ): ReturnType<ReturnType<typeof reportQuery>["summary"]>;
  /** Rewrite the add-on's summary reports from now on. */
  rewrite(change: ReportRewrite | undefined): void;
  /** The add-on's Clockify transport: roster changes and report rewrites applied. */
  transport(
    request: Request,
    next: (request: Request) => Promise<Response>,
  ): Promise<Response>;
}

export interface Lab extends FeedTwin {
  readonly clock: ReturnType<typeof emulateAddon>;
  readonly app: Awaited<ReturnType<CompiledAddon["ready"]>>;
  readonly ids: { readonly workspaceId: string; readonly addonId: string };
  /** Define a feed as an admin in the page and return its URL. */
  create(
    definition: Record<string, unknown>,
  ): Promise<{ url: string; feed: string }>;
  action(path: string, body: unknown): Promise<Record<string, unknown>>;
  close(): Promise<void>;
}

/** The twin's options: cost rates on, two clients, three projects and the given entries. */
export function twinOptions(seed: { readonly entries: readonly Entry[] }) {
  return {
    settings: { ...emulatorSettings(), isCostRateActive: true },
    seed: {
      clients: [
        { id: CLIENTS[0]!, name: "Acme" },
        { id: CLIENTS[1]!, name: "Globex" },
      ],
      projects: PROJECTS.map((id, index) => ({
        id,
        name: ["Apollo", "Borealis", "Cygnus"][index]!,
        clientId: CLIENTS[index % 2]!,
        billable: true,
        public: true,
        archived: false,
        color: "#03a9f4",
        template: false,
      })),
      entries: seed.entries,
    },
  } as const;
}

/** The defaults of the page's create form. */
export const CREATE_DEFAULTS = {
  name: "Feed",
  metrics: "duration",
  by: "project",
  range: "fixed",
  days: 1,
  from: "",
  through: "",
  timeZone: "UTC",
  projects: "",
  clients: "",
  users: "",
  format: "json",
} as const;

/**
 * Give every roster member an active workspace membership, and return the controls over what Clockify tells the
 * add-on: roster changes, report rewrites and direct reports.
 */
export function feedTwin(
  clock: ReturnType<typeof emulateAddon>,
  pullFrom: () => { fetchHandler(request: Request): Promise<Response> },
): FeedTwin {
  for (const user of clock.state.users as {
    id: string;
    memberships: unknown[];
  }[])
    user.memberships = [
      {
        userId: user.id,
        targetId: clock.workspaceId,
        membershipType: "WORKSPACE",
        membershipStatus: "ACTIVE",
      },
    ];
  let rewriting: ReportRewrite | undefined;
  const summary = `${clock.reportsUrl}/workspaces/${clock.workspaceId}/reports/summary`;
  const roster = `${clock.backendUrl}/workspaces/${clock.workspaceId}/users`;
  const members = new Map<string, { admin: boolean; active: boolean }>();
  /** The twin answers as the installing user, so a roster change is applied to what Clockify reports to the add-on. */
  async function listed(response: Response, request: Request) {
    if (!response.ok) return response;
    const query = new URL(request.url).searchParams;
    const users = (await response.json()) as {
      id: string;
      roles?: unknown[];
    }[];
    return Response.json(
      users
        .filter(
          (user) =>
            members.get(user.id)?.active !== false ||
            query.get("status") !== "ACTIVE",
        )
        .map((user) =>
          members.get(user.id)?.admin === false && user.roles
            ? { ...user, roles: [] }
            : user,
        ),
    );
  }
  const client = createClockifyClient({
    addonToken: clock.authToken,
    fetch: refusalLog().watch(clock.fetch),
    maxRetries: 0,
  });
  const workspace = client.workspace(clock.workspaceId);
  return {
    async transport(request, next) {
      if (rewriting && request.method === "POST" && request.url === summary) {
        const body = (await request.clone().json()) as Record<string, unknown>;
        return rewriting(body, () => next(request));
      }
      if (request.method === "GET" && request.url.split("?")[0] === roster)
        return listed(await next(request), request);
      return next(request);
    },
    pull(url, format) {
      const target = new URL(url);
      if (format) target.searchParams.set("format", format);
      return pullFrom().fetchHandler(new Request(target));
    },
    member(userId, change) {
      members.set(userId, {
        ...(members.get(userId) ?? { admin: true, active: true }),
        ...change,
      });
    },
    direct(query, measure) {
      let built = reportQuery(workspace, query.period).groupBy(
        ...((query.by.length
          ? query.by.map((name) => name.toUpperCase())
          : ["PROJECT"]) as ["PROJECT"]),
      );
      const where = query.where ?? {};
      if (Object.values(where).some((ids) => ids?.length))
        built = built.where(where as never);
      const report = (asked: typeof measure) =>
        (asked === "EARNED" ? built : built.amounts(asked)).summary();
      // A plan without the measure's feature refuses the report (403). The feed must then serve the time and no
      // money, which is what the report without amounts holds.
      return report(measure).catch(async (error: unknown) => {
        if (
          measure === "HIDE_AMOUNT" ||
          (error as { statusCode?: unknown } | null)?.statusCode !== 403
        )
          throw error;
        return { ...(await report("HIDE_AMOUNT")), amountsHidden: true };
      });
    },
    rewrite(change) {
      rewriting = change;
    },
  };
}

export async function lab(
  addon: CompiledAddon,
  seed: { readonly entries: readonly Entry[] },
): Promise<Lab> {
  const clock = emulateAddon({
    manifest,
    ...twinOptions(seed),
    handler: (request) => app.fetchHandler(request),
  });
  const twin = feedTwin(clock, () => app);
  const db = createSqliteDatabase(":memory:");
  const secret = Buffer.from(
    crypto.getRandomValues(new Uint8Array(32)),
  ).toString("base64");
  const app = await addon.ready({
    parentOrigin,
    publicKey: clock.publicKeyPem,
    fetch: (input, init) =>
      twin.transport(new Request(input, init), (request) =>
        clock.fetch(request),
      ),
    db,
    codec: tokenCodec(secret),
    onError: () => {},
  });
  assert.equal((await clock.sendLifecycle("INSTALLED")).status, 204);
  const ids = { workspaceId: clock.workspaceId, addonId: clock.addonId };
  async function action(path: string, body: unknown) {
    const response = await clock.sendFromComponent(path, {
      method: "POST",
      body,
    });
    assert.equal(
      response.status,
      200,
      `${path}: ${await response.clone().text()}`,
    );
    return (await response.json()) as Record<string, unknown>;
  }
  return {
    ...twin,
    clock,
    app,
    ids,
    action,
    async create(definition) {
      const reply = await action("/actions/create", {
        ...CREATE_DEFAULTS,
        ...definition,
      });
      return { url: String(reply.url), feed: String(reply.feed) };
    },
    async close() {
      await app.shutdown();
      await clock.close();
      await db.close();
    },
  };
}

/** A feed's JSON lines. */
export interface Line {
  readonly level: "row" | "total";
  readonly metric: MetricName;
  readonly unit: string;
  readonly currency: string | null;
  readonly value: number | null;
  readonly status: "known" | "unknown" | "none";
  readonly reasons: string;
  readonly [dimension: string]: unknown;
}

export async function lines(response: Response): Promise<Line[]> {
  assert.equal(response.status, 200, await response.clone().text());
  return ((await response.json()) as { lines: Line[] }).lines;
}

/** The expected total of each metric from the direct report: one value per currency for money, in minor units. */
export async function expectedTotals(
  l: Pick<FeedTwin, "direct">,
  query: DataQuery,
) {
  const expectations = new Map<string, number | null>();
  for (const metric of query.metrics) {
    const measure = METRICS[metric].summary.amountShown;
    const run = await l.direct(
      query,
      measure === "HIDE_AMOUNT" ? "EARNED" : measure,
    );
    if (metric === "entries")
      expectations.set(metric, run.totals.entriesCount ?? null);
    else if (metric === "duration")
      expectations.set(metric, run.totals.seconds ?? null);
    else if (metric === "billableDuration")
      // Clockify reports 0 billable time in every report without amounts (its behaviour model, data.earned-time), so
      // that 0 says nothing.
      expectations.set(
        metric,
        run.amountsHidden ? null : (run.totals.billableSeconds ?? null),
      );
    else {
      for (const { currency, amounts } of run.amounts.byCurrency) {
        const value = amounts[measure as "EARNED"];
        if (value !== undefined)
          expectations.set(`${metric}/${currency}`, roundMinorUnits(value));
      }
      // A report with no amount, such as an empty one, gives one money line without a currency or a number.
      if (![...expectations.keys()].some((key) => key.startsWith(`${metric}/`)))
        expectations.set(`${metric}/null`, null);
    }
  }
  return expectations;
}
