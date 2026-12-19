/**
 * The data feeds' business invariants, as seeded property tests against the Clockify twin with fault injection.
 * Each run makes random entries, a random feed definition and a random sequence of access changes; a failure names
 * the invariant and the seed that reproduces it (`checkFeedInvariants(addon, { seed, runs: 1 })`).
 *
 * Written as plain property tests so they can move to defineInvariants/checkInvariants of
 * @apet97/clockify-addon-sdk/testing without changing what they check.
 */
import assert from "node:assert/strict";
import type { CompiledAddon } from "@apet97/clockify-addon-sdk/define";
import { roundMinorUnits } from "@apet97/clockify115-sdk/domain";
import type { DataQuery } from "../src/lib/measure.js";
import {
  METRIC_NAMES,
  METRICS,
  type DimensionName,
} from "../src/lib/metrics.js";
import {
  OWNER,
  entries,
  expectedTotals,
  lab,
  lines,
  random,
  type Lab,
  type Line,
  type Random,
} from "./lab.js";

export const INVARIANTS = {
  same: "the feed and a direct report give the same answer",
  currencies: "currencies never mix in a total",
  unknown: "an unknown value is never served as a number",
  access: "a revoked feed or an owner without admin access serves nothing",
  uninstall: "uninstall leaves no rows and no working feed",
} as const;
type Invariant = (typeof INVARIANTS)[keyof typeof INVARIANTS];

export interface InvariantFailure {
  readonly invariant: Invariant;
  readonly seed: number;
  readonly message: string;
}
export interface InvariantReport {
  readonly ok: boolean;
  readonly runs: number;
  readonly checks: number;
  readonly failures: readonly InvariantFailure[];
}

const ZONES = ["UTC", "Europe/Belgrade", "America/New_York"];
const GROUPINGS: readonly (readonly DimensionName[])[] = [
  [],
  ["project"],
  ["project", "user"],
];
const MONEY = ["earned", "cost", "profit"] as const;

function day(offset: number) {
  return new Date(Date.parse("2026-11-01") + offset * 86_400_000)
    .toISOString()
    .slice(0, 10);
}

function scenario(r: Random) {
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
    where: projects.length ? { projects } : {},
  };
  return { entries: made, query };
}

function definition(query: DataQuery) {
  return {
    metrics: query.metrics.join(", "),
    by: query.by.join(",") || "none",
    range: "fixed",
    from: query.period.from,
    through: query.period.through,
    timeZone: query.period.timeZone,
    projects: (query.where?.projects ?? []).join(", "),
  };
}

/** Parse the CSV of a feed back into the JSON line shape. */
function csvLines(text: string): Record<string, string>[] {
  const [header, ...rows] = text
    .trimEnd()
    .split("\r\n")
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
    if (line.unit === "minor" && line.status === "known")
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

async function same(l: Lab, url: string, query: DataQuery) {
  const json = await lines(await l.pull(url, "json"));
  wellFormed(json);
  const expected = await expectedTotals(l, query);
  const served = new Map<string, number | null>();
  for (const line of totalLines(json))
    served.set(
      line.unit === "minor" ? `${line.metric}/${line.currency}` : line.metric,
      line.value,
    );
  assert.deepEqual(
    served,
    expected,
    "feed totals differ from the direct report",
  );
  if (query.by.length === 1 && query.metrics.includes("tracked_seconds")) {
    const direct = await l.direct(query, "EARNED");
    const groups = new Map(
      (direct.data.groupOne ?? []).map((group) => [
        String((group as { _id?: unknown })._id),
        group.duration,
      ]),
    );
    const rows = new Map(
      json
        .filter(
          (line) => line.level === "row" && line.metric === "tracked_seconds",
        )
        .map((line) => [String(line[query.by[0]!]), line.value]),
    );
    assert.deepEqual(rows, groups, "feed rows differ from the report groups");
  }
  const csv = csvLines(await (await l.pull(url, "csv")).text());
  assert.equal(csv.length, json.length);
  csv.forEach((row, index) => {
    const line = json[index]!;
    assert.equal(row.metric, line.metric);
    assert.equal(row.currency, line.currency ?? "");
    assert.equal(row.value, line.value === null ? "" : String(line.value));
    assert.equal(row.status, line.status);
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

async function currencies(l: Lab, url: string, query: DataQuery, r: Random) {
  const share = 0.1 + r.int(8) / 10;
  const reported = new Map<string, Map<string, number>>();
  l.rewrite(async (body, answer) => {
    const response = await answer();
    if (!response.ok) return response;
    const data = (await response.json()) as Record<string, unknown>;
    eachList(data, (list) =>
      list.flatMap((item) => {
        if (item.currency !== "USD" || typeof item.amount !== "number")
          return [item];
        const usd = Math.trunc(item.amount * share);
        return [
          { currency: "USD", amount: usd },
          { currency: "EUR", amount: item.amount - usd },
        ];
      }),
    );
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
      const expected = reported.get(METRICS[metric].measure)!;
      assert.deepEqual(
        new Map(served.map((line) => [line.currency, line.value])),
        new Map(
          [...expected].map(([currency, amount]) => [
            currency,
            roundMinorUnits(amount as never),
          ]),
        ),
        `${metric} must be one line per currency with that currency's amount`,
      );
    }
  } finally {
    l.rewrite(undefined);
  }
}

async function unknowns(l: Lab, url: string, query: DataQuery, r: Random) {
  const fault = r.pick(["hidden", "currency-missing"] as const);
  l.rewrite(async (body, answer) => {
    if (fault === "hidden")
      return body.amountShown === "HIDE_AMOUNT"
        ? answer()
        : Response.json({ code: 403, message: "Forbidden" }, { status: 403 });
    const response = await answer();
    if (!response.ok) return response;
    const data = (await response.json()) as Record<string, unknown>;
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
      const billable = line.metric === "billable_seconds";
      if (!money && !(billable && fault === "hidden")) continue;
      assert.equal(line.status, "unknown", `${fault}: ${JSON.stringify(line)}`);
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

async function access(
  l: Lab,
  url: string,
  first: string,
  query: DataQuery,
  r: Random,
) {
  let current = url;
  let feed: string | undefined = first;
  const stale: string[] = [];
  const owner = { admin: true, active: true };
  const steps = [
    async () => {
      if (!feed) return "rotate (none)";
      const { url: next } = (await l.action("/actions/rotate", { feed })) as {
        url: string;
      };
      stale.push(current);
      current = next;
      return "rotate";
    },
    async () => {
      if (!feed) return "revoke (none)";
      await l.action("/actions/revoke", { feed });
      feed = undefined;
      return "revoke";
    },
    async () => {
      if (feed) return "create (exists)";
      stale.push(current);
      const made = await l.create(definition(query));
      current = made.url;
      feed = made.feed;
      return "create";
    },
    async () => {
      owner.admin = r.chance(0.5);
      l.member(OWNER, { admin: owner.admin });
      return `admin=${owner.admin}`;
    },
    async () => {
      owner.active = r.chance(0.5);
      l.member(OWNER, { active: owner.active });
      return `active=${owner.active}`;
    },
  ];
  const trace: string[] = [];
  for (let step = 0; step < 6; step++) {
    trace.push(await r.pick(steps)());
    const serving: boolean = Boolean(feed) && owner.admin && owner.active;
    const response = await l.pull(current, "json");
    const body = await response.text();
    assert.equal(
      response.status === 200,
      serving,
      `current URL after ${trace.join(", ")}: ${response.status}`,
    );
    if (!serving) {
      assert.ok(
        [401, 403, 404].includes(response.status),
        `a refused pull answered ${response.status}`,
      );
      assert.ok(!body.includes('"lines"'), "a refused pull leaked data");
    }
    for (const old of stale) {
      const refused = await l.pull(old, "csv");
      assert.notEqual(
        refused.status,
        200,
        `a replaced URL still serves after ${trace.join(", ")}`,
      );
      assert.ok(
        !(await refused.text()).includes("metric,"),
        "a replaced URL leaked data",
      );
    }
  }
  l.member(OWNER, { admin: true, active: true });
  return current;
}

async function uninstall(l: Lab, url: string) {
  assert.equal((await l.clock.sendLifecycle("DELETED")).status, 204);
  assert.deepEqual(await l.app.residualData(l.ids), {});
  assert.notEqual(
    (await l.pull(url)).status,
    200,
    "the feed serves after uninstall",
  );
}

/** Run every invariant over `runs` seeded scenarios. */
export async function checkFeedInvariants(
  addon: CompiledAddon,
  {
    runs = 12,
    seed = 1,
  }: { readonly runs?: number; readonly seed?: number } = {},
): Promise<InvariantReport> {
  const failures: InvariantFailure[] = [];
  let checks = 0;
  for (let run = 0; run < runs; run++) {
    const current = seed + run;
    const r = random(current);
    const { entries: made, query } = scenario(r);
    const l = await lab(addon, { entries: made });
    const check = async (
      invariant: Invariant,
      body: () => Promise<unknown>,
    ) => {
      checks++;
      try {
        return await body();
      } catch (error) {
        failures.push({
          invariant,
          seed: current,
          message: error instanceof Error ? error.message : String(error),
        });
        return undefined;
      }
    };
    try {
      const { url, feed } = await l.create(definition(query));
      await check(INVARIANTS.same, () => same(l, url, query));
      await check(INVARIANTS.currencies, () => currencies(l, url, query, r));
      await check(INVARIANTS.unknown, () => unknowns(l, url, query, r));
      const last = (await check(INVARIANTS.access, () =>
        access(l, url, feed, query, r),
      )) as string | undefined;
      await check(INVARIANTS.uninstall, () => uninstall(l, last ?? url));
    } finally {
      await l.close();
    }
  }
  return { ok: failures.length === 0, runs, checks, failures };
}

export function formatReport(report: InvariantReport) {
  return report.failures
    .map(
      (failure) =>
        `${failure.invariant} (seed ${failure.seed}): ${failure.message}`,
    )
    .join("\n");
}
