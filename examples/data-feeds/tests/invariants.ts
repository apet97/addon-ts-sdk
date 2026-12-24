/**
 * The data feeds' business invariants, declared with defineInvariants and checked with checkInvariants of
 * @apet97/clockify-addon-sdk/testing against the Clockify twin. Each run makes random entries and a
 * random feed definition from its seed, then random access changes: rotate, revoke, create, and the admin who defined
 * the feed losing or regaining admin access or membership. After each change every serving feed must match a direct
 * report, keep currencies apart and never serve an unknown value as a number, and a feed that should not serve must not.
 */
import assert from "node:assert/strict";
import {
  defineInvariants,
  type InvariantSetting,
  type InvariantWorld,
} from "@apet97/clockify-addon-sdk/testing";
import { roundMinorUnits } from "@apet97/clockify115-sdk/domain";
import { SEMANTIC_CATALOG } from "@apet97/clockify115-sdk/semantic";
import type { emulateAddon } from "@apet97/clockify115-testkit/addon";
import { tokenCodec } from "../src/generated/codec.js";
import {
  GROUPINGS,
  METRIC_NAMES,
  METRICS,
  type DataQuery,
  type Filters,
  type MetricName,
} from "../src/lib/measure.js";
import {
  CLIENTS,
  CREATE_DEFAULTS,
  OTHER,
  OWNER,
  ZONES,
  entries,
  expectedTotals,
  feedTwin,
  inCurrency,
  lines,
  random,
  twinOptions,
  type FeedTwin,
  type Line,
  type Random,
} from "./lab.js";

export const INVARIANTS = {
  same: "the feed and a direct report give the same answer",
  currencies: "currencies never mix in a total or a row",
  unknown: "an unknown value is never served as a number",
  access: "a revoked feed or an owner without admin access serves nothing",
  uninstall: "uninstall leaves no rows and no working feed",
} as const;
const MONEY = ["earned", "cost", "profit"] as const;

function day(offset: number) {
  return new Date(Date.parse("2026-11-01") + offset * 86_400_000)
    .toISOString()
    .slice(0, 10);
}

/**
 * The seed's feed filter beside an optional project filter: seeds 1, 4, 7… filter to one client, seeds 2, 5, 8… to
 * one user, the rest to neither. Both clients and both users have entries in every run, so a feed that ignores either
 * filter serves other totals than the direct report.
 */
function filterOf(seed: number, r: Random): Filters {
  if (seed % 3 === 1) return { clients: [r.pick(CLIENTS)] };
  if (seed % 3 === 2) return { users: [r.pick([OWNER, OTHER])] };
  return {};
}

function scenario(r: Random, seed: number) {
  const days = 3 + r.int(8);
  const start = r.int(20);
  const [from, through] = [day(start), day(start + days - 1)];
  const made = entries(r, from, days);
  const inRange = made.filter(
    (item) => item.timeInterval.start.slice(0, 10) <= through,
  );
  const metrics = METRIC_NAMES.filter(() => r.chance(0.5));
  if (!metrics.length) metrics.push(r.pick(METRIC_NAMES));
  const projects = r.chance(0.3)
    ? r.subset([...new Set(inRange.map((item) => item.projectId))])
    : [];
  const query: DataQuery = {
    metrics,
    by: r.pick(GROUPINGS),
    period: { from, through, timeZone: r.pick(ZONES) },
    where: { ...(projects.length ? { projects } : {}), ...filterOf(seed, r) },
  };
  // The feed's default format, served when a pull names none.
  const format = r.pick(["json", "csv"] as const);
  return { entries: made, query, format };
}

function definition(query: DataQuery) {
  return {
    metrics: query.metrics,
    by: query.by.join(",") || "none",
    range: "fixed",
    from: query.period.from,
    through: query.period.through,
    timeZone: query.period.timeZone,
    projects: query.where?.projects ?? [],
    clients: query.where?.clients ?? [],
    users: query.where?.users ?? [],
  };
}

/** The filters with their IDs in one order. The form gives them in the order of the names. */
const inOneOrder = (where: Filters = {}) =>
  Object.fromEntries(
    Object.entries(where).map(([field, ids]) => [field, ids?.toSorted()]),
  );

/** Parse the CSV of a feed back into the JSON line shape. */
function csvLines(text: string): Record<string, string>[] {
  const [header, ...rows] = text
    .trimEnd()
    .split("\n")
    .map((row) => row.split(","));
  return rows.map((cells) =>
    Object.fromEntries(
      header!.map((name, index) => [name, cells[index] ?? ""]),
    ),
  );
}

const totalLines = (all: readonly Line[]) =>
  all.filter((line) => line.level === "total");

/** Every line: an unknown value has no number, a known one has one, and money of one value never repeats a currency. */
function wellFormed(all: readonly Line[]) {
  const seen = new Set<string>();
  for (const line of all) {
    if (line.status === "known")
      assert.equal(typeof line.value, "number", JSON.stringify(line));
    else assert.equal(line.value, null, JSON.stringify(line));
    if (line.unit === "hundredths" && line.status === "known")
      assert.match(String(line.currency), /^[A-Z]{3}$/, JSON.stringify(line));
    const id = JSON.stringify(
      Object.entries(line).filter(
        ([name]) => !["value", "status", "reasons"].includes(name),
      ),
    );
    assert.ok(!seen.has(id), `Two lines for ${id}.`);
    seen.add(id);
  }
}

type ReportGroup = {
  _id?: unknown;
  id?: unknown;
  children?: ReportGroup[] | null;
  amounts?: { type?: unknown; amountByCurrency?: Amount[] }[];
  [field: string]: unknown;
};

/** A leaf group of the direct report and the group names on the path to it, outermost first. */
type Leaf = { group: ReportGroup; names: (string | null)[] };

/** The direct report's leaf groups, keyed by the grouping's IDs from the outermost level in. */
function directLeaves(
  groups: readonly ReportGroup[] | null | undefined,
  depth: number,
  prefix: readonly (string | null)[] = [],
  names: readonly (string | null)[] = [],
): Map<string, Leaf> {
  const text = (value: unknown) =>
    typeof value === "string" && value ? value : null;
  const found = new Map<string, Leaf>();
  for (const group of groups ?? []) {
    const key = [...prefix, text(group._id ?? group.id)];
    const path = [...names, text(group.name)];
    if (depth > 1)
      for (const [inner, leaf] of directLeaves(
        group.children,
        depth - 1,
        key,
        path,
      ))
        found.set(inner, leaf);
    else found.set(JSON.stringify(key), { group, names: path });
  }
  return found;
}

/**
 * What a row must serve for one metric, read straight from the direct report's group: `currency → value` for a
 * known value (money has one entry per currency, other units one entry under ""), `"none"` for a known empty money
 * list, and `"unknown"` when the group does not carry the value. The catalog says that no group carries the number of
 * entries or the billable time: for those the feed's rows must be unknown, which this compares too.
 */
function expectedCell(
  metric: MetricName,
  group: ReportGroup | undefined,
): Map<string, number> | "none" | "unknown" {
  const { summary } = METRICS[metric];
  if (!group || !summary.group) return "unknown";
  if (summary.group !== "amounts") {
    const value = group[summary.group];
    return typeof value === "number" ? new Map([["", value]]) : "unknown";
  }
  const item = (group.amounts ?? []).find(
    (amount) => amount.type === summary.amountShown,
  );
  if (!item || !Array.isArray(item.amountByCurrency)) return "unknown";
  if (!item.amountByCurrency.length) return "none";
  const values = new Map<string, number>();
  for (const { currency, amount } of item.amountByCurrency) {
    if (typeof currency !== "string" || typeof amount !== "number")
      return "unknown";
    values.set(currency, roundMinorUnits(amount as never));
  }
  return values;
}

/** What a row served for one metric, in the shape of expectedCell. */
function servedCell(
  found: readonly Line[],
): Map<string, number> | "none" | "unknown" | string {
  if (found.length === 1 && found[0]!.status === "unknown") return "unknown";
  if (found.length === 1 && found[0]!.status === "none") return "none";
  if (found.every((line) => line.status === "known"))
    return new Map(found.map((line) => [line.currency ?? "", line.value!]));
  return `mixed lines ${JSON.stringify(found)}`;
}

type Measure = "EARNED" | "COST" | "PROFIT";

/**
 * Every row line, for every metric, against the direct report's leaf groups: the same rows, and in each row the same
 * value per currency (money from the report run with that metric's own measure, time from any of them). `report`
 * answers the direct report for a measure; by default the unfaulted one.
 */
async function sameRows(
  l: FeedTwin,
  json: readonly Line[],
  query: DataQuery,
  report: (
    measure: Measure,
  ) => Promise<readonly ReportGroup[] | undefined> = async (measure) =>
    (await l.direct(query, measure)).data.groupOne as ReportGroup[] | undefined,
) {
  if (!query.by.length) {
    assert.equal(
      json.filter((line) => line.level === "row").length,
      0,
      "an ungrouped feed has no rows",
    );
    return;
  }
  const rowKey = (line: Line) =>
    JSON.stringify(
      query.by.map((name) => (line[name] as string | null) ?? null),
    );
  const served = new Map<string, Line[]>();
  for (const line of json)
    if (line.level === "row") {
      const key = `${rowKey(line)}/${line.metric}`;
      served.set(key, [...(served.get(key) ?? []), line]);
    }
  const reports = new Map<string, Map<string, Leaf>>();
  // Each row's names are the direct report's group names at every level.
  const named = directLeaves(await report("EARNED"), query.by.length);
  for (const line of json)
    if (line.level === "row")
      query.by.forEach((name, index) =>
        assert.equal(
          line[`${name}_name`] ?? null,
          named.get(rowKey(line))?.names[index] ?? null,
          `row ${rowKey(line)} ${name}_name differs from the report group`,
        ),
      );
  for (const metric of query.metrics) {
    const measure = METRICS[metric].summary.amountShown;
    const sent = measure === "HIDE_AMOUNT" ? "EARNED" : measure;
    let leaves = reports.get(sent);
    if (!leaves) {
      leaves = directLeaves(await report(sent), query.by.length);
      reports.set(sent, leaves);
    }
    const rows = [
      ...new Set(json.filter((line) => line.level === "row").map(rowKey)),
    ].sort();
    assert.deepEqual(
      rows,
      [...leaves.keys()].sort(),
      `the feed's ${query.by.join("/")} rows differ from the report groups`,
    );
    for (const key of rows)
      assert.deepEqual(
        servedCell(served.get(`${key}/${metric}`) ?? []),
        expectedCell(metric, leaves.get(key)?.group),
        `row ${key} ${metric} differs from the report group`,
      );
  }
}

/** The columns of a grouping, in order, as the README promises them. */
const COLUMNS = (by: readonly string[]) => [
  "level",
  ...by.flatMap((name) => [name, `${name}_name`]),
  "metric",
  "unit",
  "currency",
  "value",
  "status",
  "reasons",
];

/**
 * Everything around the lines: the feed's ID and name, the layout version, the query, each metric's catalog entry
 * from the SDK and the columns, in the JSON and as the CSV header; and in every line, exactly those fields, the
 * catalog's unit (hundredths for money) and reasons only on a value that is not known.
 */
function envelope(
  body: Record<string, unknown>,
  csvHeader: string,
  query: DataQuery,
  feed: string | undefined,
) {
  const columns = COLUMNS(query.by);
  assert.deepEqual(
    Object.keys(body).sort(),
    ["columns", "feed", "layout", "lines", "metrics", "query"],
    "the feed's JSON fields",
  );
  assert.deepEqual(body.feed, { id: feed, name: CREATE_DEFAULTS.name }, "feed");
  assert.equal(body.layout, 3, "layout");
  assert.deepEqual(body.columns, columns, "columns");
  assert.equal(csvHeader, columns.join(","), "the CSV header");
  const served = body.query as DataQuery;
  assert.deepEqual(
    {
      metrics: served.metrics,
      by: served.by,
      period: served.period,
      where: inOneOrder(served.where),
    },
    {
      metrics: query.metrics,
      by: query.by,
      period: query.period,
      where: inOneOrder(query.where),
    },
    "the query the feed answers",
  );
  assert.deepEqual(
    body.metrics,
    Object.fromEntries(
      query.metrics.map((name) => [name, SEMANTIC_CATALOG.metrics[name]]),
    ),
    "the metrics' catalog entries",
  );
  for (const line of body.lines as Line[]) {
    assert.deepEqual(
      Object.keys(line).sort(),
      [...columns].sort(),
      "a line's fields",
    );
    assert.equal(
      line.unit,
      SEMANTIC_CATALOG.metrics[line.metric].unit.replace("money", "hundredths"),
      `${line.metric} unit`,
    );
    assert.equal(
      line.reasons === "",
      line.status !== "unknown",
      `reasons of ${JSON.stringify(line)}`,
    );
  }
}

async function same(
  l: FeedTwin,
  url: string,
  query: DataQuery,
  feed: string | undefined,
  format: "json" | "csv",
) {
  // A pull that names no format gets the feed's default format.
  assert.match(
    (await l.pull(url)).headers.get("content-type") ?? "",
    format === "csv" ? /^text\/csv/ : /^application\/json/,
    `the default format ${format}`,
  );
  const raw = (await (await l.pull(url, "json")).json()) as Record<
    string,
    unknown
  >;
  const json = raw.lines as Line[];
  wellFormed(json);
  const expected = await expectedTotals(l, query);
  const served = new Map<string, number | null>();
  for (const line of totalLines(json))
    served.set(
      line.unit === "hundredths"
        ? `${line.metric}/${line.currency}`
        : line.metric,
      line.value,
    );
  assert.deepEqual(
    served,
    expected,
    "feed totals differ from the direct report",
  );
  await sameRows(l, json, query);
  const csvText = await (await l.pull(url, "csv")).text();
  envelope(raw, csvText.split("\n")[0]!, query, feed);
  const csv = csvLines(csvText);
  assert.equal(csv.length, json.length);
  // Every column of every CSV line is the JSON line's field, as CSV writes it.
  const asCsv = (value: unknown) =>
    value === null || value === undefined
      ? ""
      : typeof value === "string" && /^[=+\-@\t\r]/.test(value)
        ? `'${value}`
        : String(value);
  csv.forEach((row, index) => {
    const line = json[index]!;
    assert.deepEqual(
      Object.keys(row).sort(),
      Object.keys(line).sort(),
      "the CSV columns differ from the JSON fields",
    );
    for (const [field, value] of Object.entries(line))
      assert.equal(row[field], asCsv(value), `CSV line ${index} ${field}`);
  });
}

type Amount = { currency?: unknown; amount?: unknown };
type Totals = { amounts?: { type?: unknown; amountByCurrency?: Amount[] }[] };

/** Apply a change to every per-currency list of a summary report: its totals and its groups at every level. */
function eachList(
  data: Record<string, unknown>,
  change: (list: Amount[]) => Amount[],
) {
  const visit = (item: Record<string, unknown>) => {
    if (Array.isArray(item.amounts))
      for (const amount of item.amounts as { amountByCurrency?: Amount[] }[])
        if (Array.isArray(amount.amountByCurrency))
          amount.amountByCurrency = change(amount.amountByCurrency);
    if (Array.isArray(item.totalAmountByCurrency))
      item.totalAmountByCurrency = change(
        item.totalAmountByCurrency as Amount[],
      );
    for (const child of (item.children as
      Record<string, unknown>[] | undefined) ?? [])
      visit(child);
  };
  for (const total of (data.totals as
    (Record<string, unknown> | null)[] | undefined) ?? [])
    if (total) visit(total);
  for (const group of (data.groupOne as
    Record<string, unknown>[] | undefined) ?? [])
    visit(group);
}

async function currencies(
  l: FeedTwin,
  url: string,
  query: DataQuery,
  r: Random,
  base: string,
) {
  const share = 0.1 + r.int(8) / 10;
  const other = base === "EUR" ? "USD" : "EUR";
  /** Split every amount in the workspace's currency, in the totals and in every group, into two currencies. */
  const split = (data: Record<string, unknown>) =>
    eachList(data, (list) =>
      list.flatMap((item) => {
        if (item.currency !== base || typeof item.amount !== "number")
          return [item];
        const part = Math.trunc(item.amount * share);
        return [
          { currency: base, amount: part },
          { currency: other, amount: item.amount - part },
        ];
      }),
    );
  const reported = new Map<string, Map<string, number>>();
  l.rewrite(async (body, answer) => {
    const response = await answer();
    if (!response.ok) return response;
    const data = (await response.json()) as Record<string, unknown>;
    split(data);
    const measure = String(body.amountShown ?? "EARNED");
    for (const total of (data.totals as (Totals | null)[] | undefined) ?? [])
      for (const amount of total?.amounts ?? [])
        if (amount.type === measure)
          reported.set(
            measure,
            new Map(
              (amount.amountByCurrency ?? []).map((item) => [
                String(item.currency),
                Number(item.amount),
              ]),
            ),
          );
    return Response.json(data);
  });
  try {
    const json = await lines(await l.pull(url, "json"));
    wellFormed(json);
    for (const metric of MONEY) {
      if (!query.metrics.includes(metric)) continue;
      const served = totalLines(json).filter((line) => line.metric === metric);
      const expected = reported.get(METRICS[metric].summary.amountShown);
      assert.deepEqual(
        new Map(served.map((line) => [line.currency, line.value])),
        // An empty report has no total, so the feed serves one line without a currency or a number.
        expected
          ? new Map(
              [...expected].map(([currency, amount]) => [
                currency,
                roundMinorUnits(amount as never),
              ]),
            )
          : new Map([[null, null]]),
        `${metric} must be one line per currency with that currency's amount`,
      );
    }
    // Every row, for every metric, against the direct report's groups split the same way.
    await sameRows(l, json, query, async (measure) => {
      const data = structuredClone(
        (await l.direct(query, measure)).data,
      ) as Record<string, unknown>;
      split(data);
      return data.groupOne as ReportGroup[] | undefined;
    });
  } finally {
    l.rewrite(undefined);
  }
}

async function unknowns(l: FeedTwin, url: string, query: DataQuery, r: Random) {
  const fault = r.pick(["hidden", "missing-currency"] as const);
  // An empty report has no amount to strip, so its money stays not reported.
  const report = { stripped: false };
  // The measures that the workspace's plan does not include: Clockify refuses their reports with 403.
  const refused = new Set<string>();
  l.rewrite(async (body, answer) => {
    if (fault === "hidden")
      return body.amountShown === "HIDE_AMOUNT"
        ? answer()
        : Response.json({ code: 403, message: "Forbidden" }, { status: 403 });
    const response = await answer();
    if (response.status === 403)
      refused.add(String(body.amountShown ?? "EARNED"));
    if (!response.ok) return response;
    const data = (await response.json()) as Record<string, unknown>;
    if ((data.totals as unknown[] | undefined)?.length) report.stripped = true;
    eachList(data, (list) => list.map(({ amount }) => ({ amount })));
    return Response.json(data);
  });
  try {
    const response = await l.pull(url, r.pick(["json", "csv"] as const));
    assert.equal(response.status, 200);
    const text = await response.text();
    const served: Record<string, unknown>[] = text.startsWith("{")
      ? (JSON.parse(text) as { lines: Line[] }).lines
      : csvLines(text);
    for (const line of served) {
      const money = (MONEY as readonly string[]).includes(String(line.metric));
      const billable = line.metric === "billableDuration";
      const hidden =
        fault === "hidden" ||
        refused.has(METRICS[line.metric as MetricName].summary.amountShown);
      if (!money && !(billable && hidden)) continue;
      assert.equal(line.status, "unknown", `${fault}: ${JSON.stringify(line)}`);
      // The reason names what made it unknown: hidden from the caller, or reported without a currency.
      assert.match(
        String(line.reasons),
        hidden
          ? /\bhidden\b/
          : report.stripped
            ? /\bmissing-currency\b/
            : /\bnot-reported\b/,
        `${fault} reason: ${JSON.stringify(line)}`,
      );
      assert.ok(
        line.value === null || line.value === "",
        `${fault}: ${JSON.stringify(line)}`,
      );
    }
    for (const metric of query.metrics)
      assert.ok(
        served.some((line) => line.metric === metric && line.level === "total"),
        `the total of ${metric} is missing`,
      );
  } finally {
    l.rewrite(undefined);
  }
}

/** One run's feed: what the steps did, so the rules know what must serve. */
interface FeedRun {
  readonly twin: FeedTwin;
  readonly query: DataQuery;
  readonly format: "json" | "csv";
  readonly r: Random;
  url: string;
  feed: string | undefined;
  readonly stale: string[];
  /** Who defined the feed: the workspace owner, or the second admin, whose access changes. */
  definer: string;
  readonly second: { admin: boolean; active: boolean };
}

const scenarios = new Map<number, ReturnType<typeof scenario>>();
/** The seed's entries and feed definition. The same seed gives the same scenario. */
function scenarioOf(seed: number) {
  let made = scenarios.get(seed);
  if (!made) scenarios.set(seed, (made = scenario(random(seed), seed)));
  return made;
}

const runs = new WeakMap<InvariantWorld, FeedRun>();
function feedRun(world: InvariantWorld): FeedRun {
  const run = runs.get(world);
  assert.ok(run, "The run's feed is set up.");
  return run;
}
const twins = new WeakMap<InvariantWorld, FeedTwin>();
function twinOf(world: InvariantWorld): FeedTwin {
  let twin = twins.get(world);
  if (!twin)
    twins.set(
      world,
      (twin = feedTwin(
        world.clock as unknown as ReturnType<typeof emulateAddon>,
        () => world.app,
      )),
    );
  return twin;
}

const hasAccess = ({ second }: FeedRun) => second.admin && second.active;
const serving = (run: FeedRun) =>
  Boolean(run.feed) && (run.definer === OWNER || hasAccess(run));

async function act(
  world: InvariantWorld,
  path: string,
  body: unknown,
  user = OWNER,
) {
  const response = await world.action(path, body, { user });
  assert.equal(
    response.status,
    200,
    `${path}: ${await response.clone().text()}`,
  );
  return (await response.json()) as Record<string, unknown>;
}

async function create(world: InvariantWorld, query: DataQuery, user: string) {
  const { format } = scenarioOf(world.seed);
  const reply = await act(
    world,
    "/actions/create",
    { ...CREATE_DEFAULTS, ...definition(query), format },
    user,
  );
  return { url: String(reply.url), feed: String(reply.feed) };
}

/** Only a serving feed is compared with Clockify; the access rule covers the rest. */
const whenServing =
  (check: (run: FeedRun, world: InvariantWorld) => Promise<unknown>) =>
  (world: InvariantWorld) => {
    const run = feedRun(world);
    world.compared(Number(serving(run)), "a feed that serves");
    return serving(run) ? check(run, world) : undefined;
  };

export const feedInvariants = defineInvariants({
  // Every step pulls each serving feed several times at one virtual instant, so the twin's request budget is off.
  emulator: (seed: number, { currency }: InvariantSetting) => ({
    ...twinOptions({ entries: inCurrency(scenarioOf(seed).entries, currency) }),
    rateLimit: false,
  }),
  env: {
    codec: tokenCodec(
      Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString(
        "base64",
      ),
    ),
  },
  transport: (request, next, world) => twinOf(world).transport(request, next),
  async setup(world) {
    const twin = twinOf(world);
    const { query, format } = scenarioOf(world.seed);
    // The checks draw from their own stream, so the steps' choices do not move them.
    const r = random(world.seed * 7919 + 1);
    const { url, feed } = await create(world, query, OTHER);
    runs.set(world, {
      twin,
      query,
      format,
      r,
      url,
      feed,
      stale: [],
      definer: OTHER,
      second: { admin: true, active: true },
    });
  },
  invariants: [
    {
      name: INVARIANTS.same,
      check: whenServing((run) =>
        same(run.twin, run.url, run.query, run.feed, run.format),
      ),
    },
    {
      name: INVARIANTS.currencies,
      check: whenServing((run, { setting }) =>
        currencies(run.twin, run.url, run.query, run.r, setting.currency),
      ),
    },
    {
      name: INVARIANTS.unknown,
      check: whenServing((run) =>
        unknowns(run.twin, run.url, run.query, run.r),
      ),
    },
    {
      name: INVARIANTS.access,
      async check(world) {
        const run = feedRun(world);
        const response = await run.twin.pull(run.url, "json");
        const body = await response.text();
        world.compared(
          run.stale.length + Number(!serving(run)),
          "a feed that must not serve",
        );
        if ((response.status === 200) !== serving(run))
          return `The current URL answered ${response.status} with feed=${Boolean(run.feed)}, definer=${run.definer}, admin=${run.second.admin}, active=${run.second.active}.`;
        if (!serving(run)) {
          if (![401, 403, 404].includes(response.status))
            return `A refused pull answered ${response.status}.`;
          if (body.includes('"lines"')) return "A refused pull leaked data.";
        }
        for (const old of run.stale) {
          const refused = await run.twin.pull(old, "csv");
          if (refused.status === 200) return "A replaced URL still serves.";
          if ((await refused.text()).includes("metric,"))
            return "A replaced URL leaked data.";
        }
      },
    },
  ],
  removed: [
    {
      name: INVARIANTS.uninstall,
      async check(world) {
        const run = feedRun(world);
        const left = await world.app.residualData({
          workspaceId: world.workspaceId,
          addonId: world.addonId,
        });
        world.compared(1, "a workspace that removed the add-on");
        if (Object.values(left).some((count) => count > 0))
          return `Rows remain: ${JSON.stringify(left)}.`;
        if ((await run.twin.pull(run.url)).status === 200)
          return "The feed serves after uninstall.";
      },
    },
  ],
  steps: [
    {
      name: "rotate the feed URL",
      async run(world) {
        const run = feedRun(world);
        if (!run.feed) return world.note("no feed to rotate");
        const { url } = (await act(world, "/actions/rotate", {
          feed: run.feed,
        })) as { url: string };
        run.stale.push(run.url);
        run.url = url;
      },
    },
    {
      name: "revoke the feed",
      async run(world) {
        const run = feedRun(world);
        if (!run.feed) return world.note("no feed to revoke");
        await act(world, "/actions/revoke", { feed: run.feed });
        run.feed = undefined;
      },
    },
    {
      name: "define the feed again",
      async run(world) {
        const run = feedRun(world);
        if (run.feed) return world.note("the feed exists");
        run.stale.push(run.url);
        // From now on, the access of whoever defines it counts.
        run.definer = hasAccess(run) ? OTHER : OWNER;
        const made = await create(world, run.query, run.definer);
        run.url = made.url;
        run.feed = made.feed;
      },
    },
    {
      name: "the second admin's role changes",
      run(world) {
        const run = feedRun(world);
        run.second.admin = world.random.chance(0.5);
        run.twin.member(OTHER, { admin: run.second.admin });
        world.note(`admin=${run.second.admin}`);
      },
    },
    {
      name: "the second admin's membership changes",
      run(world) {
        const run = feedRun(world);
        run.second.active = world.random.chance(0.5);
        run.twin.member(OTHER, { active: run.second.active });
        world.note(`active=${run.second.active}`);
      },
    },
  ],
  length: 6,
});
