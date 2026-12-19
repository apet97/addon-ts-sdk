import { reportAmounts } from "@apet97/clockify115-sdk/report-query";
import { runTimeReport, summaryFilter } from "@apet97/clockify115-sdk/reports";
import { roundMinorUnits } from "@apet97/clockify115-sdk/domain";
import {
  DIMENSIONS,
  METRICS,
  measuresFor,
  type DimensionName,
  type Measure,
  type MetricName,
  type Unit,
  type UnknownReason,
} from "./metrics.js";

/** Inclusive local calendar days, as in the SDK's ReportDateRange. */
export interface Period {
  readonly from: string;
  readonly through: string;
  readonly timeZone: string;
}

export interface Filters {
  readonly projects?: readonly string[];
  readonly clients?: readonly string[];
  readonly users?: readonly string[];
}

export interface DataQuery {
  readonly metrics: readonly MetricName[];
  readonly by: readonly DimensionName[];
  readonly period: Period;
  readonly where?: Filters;
}

/** One value. Money has one cell per currency; an unknown value has no number, never zero. */
export interface Cell {
  readonly metric: MetricName;
  readonly unit: Unit;
  readonly currency: string | null;
  readonly value: number | null;
  /** `none` is a known, empty money list. */
  readonly status: "known" | "unknown" | "none";
  readonly reasons: readonly UnknownReason[];
}

export interface Row {
  readonly key: Readonly<Partial<Record<DimensionName, string | null>>>;
  readonly names: Readonly<Partial<Record<DimensionName, string | null>>>;
  readonly cells: readonly Cell[];
}

export interface DataTable {
  readonly query: DataQuery;
  readonly rows: readonly Row[];
  readonly totals: readonly Cell[];
}

type Totals = {
  readonly entriesCount?: unknown;
  readonly totalTime?: unknown;
  readonly totalBillableTime?: unknown;
  readonly amounts?: unknown;
};
type Group = {
  readonly _id?: unknown;
  readonly id?: unknown;
  readonly name?: unknown;
  readonly duration?: unknown;
  readonly entriesCount?: unknown;
  readonly amounts?: unknown;
  readonly children?: readonly Group[];
};
export type SummaryResponse = {
  readonly totals?: readonly (Totals | null)[] | null;
  readonly groupOne?: readonly Group[] | null;
};
/** Sends one summary report request. `ctx.clockify.reports.summary` fits. */
export type SendSummary = (request: SummaryRequest) => PromiseLike<unknown>;
export type SummaryRequest = ReturnType<typeof request>;
type SummaryGroup = Parameters<typeof summaryFilter>[0][number];

interface Run {
  readonly measure: Measure;
  readonly data?: SummaryResponse;
  readonly hidden: boolean;
}

const ID_FILTERS = ["projects", "clients", "users"] as const;

function request(query: DataQuery, measure: Measure | undefined) {
  const { period, where = {} } = query;
  const groups: SummaryGroup[] = query.by.length
    ? query.by.map((name) => DIMENSIONS[name])
    : ["PROJECT"];
  const filters: Partial<
    Record<(typeof ID_FILTERS)[number], { ids: string[]; contains: "CONTAINS" }>
  > = {};
  for (const name of ID_FILTERS) {
    const ids = where[name];
    if (ids?.length) filters[name] = { ids: [...ids], contains: "CONTAINS" };
  }
  return {
    dateRangeStart: `${period.from}T00:00:00.000Z`,
    dateRangeEnd: `${period.through}T23:59:59.999Z`,
    timeZone: period.timeZone,
    rounding: false,
    ...(measure && { amountShown: measure }),
    ...filters,
    summaryFilter: summaryFilter(groups),
  };
}

function forbidden(error: unknown) {
  return (error as { statusCode?: unknown } | null)?.statusCode === 403;
}

/** Run one report per measure. EARNED falls back to a report without amounts when the caller may not see them. */
async function runs(query: DataQuery, send: SendSummary): Promise<Run[]> {
  const done: Run[] = [];
  const summary = async (sent: SummaryRequest) =>
    (await send(sent)) as SummaryResponse;
  const read = (measure: Measure | undefined) =>
    summary(request(query, measure));
  for (const measure of measuresFor(query.metrics)) {
    if (measure === "EARNED") {
      const run = await runTimeReport(request(query, undefined), summary);
      done.push({ measure, data: run.data, hidden: run.amountsHidden });
    } else if (measure === "HIDE_AMOUNT") {
      done.push({ measure, data: await read(measure), hidden: false });
    } else {
      try {
        done.push({ measure, data: await read(measure), hidden: false });
      } catch (error) {
        if (!forbidden(error)) throw error;
        done.push({ measure, hidden: true });
      }
    }
  }
  const timeNeeded = query.metrics.some(
    (name) => METRICS[name].measure === "HIDE_AMOUNT",
  );
  if (timeNeeded && !done.some((run) => run.data))
    done.push({
      measure: "HIDE_AMOUNT",
      data: await read("HIDE_AMOUNT"),
      hidden: false,
    });
  return done;
}

function unknown(metric: MetricName, ...reasons: UnknownReason[]): Cell {
  return {
    metric,
    unit: METRICS[metric].unit,
    currency: null,
    value: null,
    status: "unknown",
    reasons,
  };
}

function count(metric: MetricName, value: unknown): Cell {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? {
        metric,
        unit: METRICS[metric].unit,
        currency: null,
        value,
        status: "known",
        reasons: [],
      }
    : unknown(metric, value === undefined ? "not-reported" : "invalid");
}

const REASONS: Readonly<Record<string, UnknownReason>> = {
  "missing-currency": "currency-missing",
  "conflicting-currency": "conflict",
  "conflicting-amount": "conflict",
  "invalid-amount": "invalid",
};

/** Money only from per-currency lists, one cell per currency, rounded once. Any doubt makes the whole value unknown. */
function money(
  metric: MetricName,
  measure: Measure,
  source: Totals | Group | undefined,
  hidden: boolean,
): Cell[] {
  if (hidden) return [unknown(metric, "hidden")];
  const items = Array.isArray(source?.amounts) ? source.amounts : undefined;
  if (
    !items?.some(
      (item: unknown) => (item as { type?: unknown } | null)?.type === measure,
    )
  )
    return [unknown(metric, "not-reported")];
  const { byCurrency, unknown: issues } = reportAmounts([
    { amounts: items } as never,
  ]);
  const relevant = issues.filter(
    (issue) => issue.type === measure || issue.type === "AMOUNT",
  );
  if (relevant.length)
    return [
      unknown(
        metric,
        ...new Set(relevant.map((issue) => REASONS[issue.reason] ?? "invalid")),
      ),
    ];
  const cells = byCurrency.flatMap(({ currency, amounts }) => {
    const value = amounts[measure as keyof typeof amounts];
    return value === undefined
      ? []
      : [
          {
            metric,
            unit: "minor" as const,
            currency,
            value: roundMinorUnits(value),
            status: "known" as const,
            reasons: [],
          },
        ];
  });
  return cells.length
    ? cells.sort((a, b) => (a.currency! < b.currency! ? -1 : 1))
    : [
        {
          metric,
          unit: "minor",
          currency: null,
          value: null,
          status: "none",
          reasons: [],
        },
      ];
}

function cellsFor(
  query: DataQuery,
  sources: ReadonlyMap<Measure, { source?: Totals | Group; hidden: boolean }>,
  time: Totals | Group | undefined,
  level: "total" | "row",
): Cell[] {
  return query.metrics.flatMap((metric): Cell[] => {
    const { measure } = METRICS[metric];
    if (metric === "entries")
      return [
        count(
          metric,
          level === "total"
            ? (time as Totals | undefined)?.entriesCount
            : (time as Group | undefined)?.entriesCount,
        ),
      ];
    if (metric === "tracked_seconds")
      return [
        count(
          metric,
          level === "total"
            ? (time as Totals | undefined)?.totalTime
            : (time as Group | undefined)?.duration,
        ),
      ];
    const run = sources.get(measure);
    if (!run) return [unknown(metric, "not-reported")];
    if (metric === "billable_seconds")
      return run.hidden
        ? [unknown(metric, "hidden")]
        : level === "total"
          ? [
              count(
                metric,
                (run.source as Totals | undefined)?.totalBillableTime,
              ),
            ]
          : [unknown(metric, "not-reported")];
    return money(metric, measure, run.source, run.hidden);
  });
}

function onlyTotals(data: SummaryResponse | undefined) {
  const totals = (data?.totals ?? []).filter(
    (item): item is Totals => item != null,
  );
  return totals.length > 1 ? null : totals[0];
}

function text(value: unknown) {
  return typeof value === "string" && value ? value : null;
}

/** Leaf groups of a summary report, with the ID and name of each level. */
function leaves(
  query: DataQuery,
  data: SummaryResponse | undefined,
): Map<string, { key: Row["key"]; names: Row["names"]; group: Group }> {
  const found = new Map<
    string,
    { key: Row["key"]; names: Row["names"]; group: Group }
  >();
  const walk = (
    groups: readonly Group[] | null | undefined,
    depth: number,
    key: Record<string, string | null>,
    names: Record<string, string | null>,
  ) => {
    const dimension = query.by[depth]!;
    for (const group of groups ?? []) {
      const nextKey = { ...key, [dimension]: text(group._id ?? group.id) };
      const nextNames = { ...names, [dimension]: text(group.name) };
      if (depth + 1 < query.by.length)
        walk(group.children, depth + 1, nextKey, nextNames);
      else
        found.set(JSON.stringify(query.by.map((name) => nextKey[name])), {
          key: nextKey,
          names: nextNames,
          group,
        });
    }
  };
  if (query.by.length) walk(data?.groupOne, 0, {}, {});
  return found;
}

function compareKeys(a: Row, b: Row, by: readonly DimensionName[]) {
  for (const name of by) {
    const [x, y] = [a.key[name] ?? null, b.key[name] ?? null];
    if (x === y) continue;
    if (x === null) return 1;
    if (y === null) return -1;
    return x < y ? -1 : 1;
  }
  return 0;
}

/** Answer a feed's query from the summary report: totals as Clockify reports them, and one row per group. */
export async function measureReport(
  query: DataQuery,
  send: SendSummary,
): Promise<DataTable> {
  const done = await runs(query, send);
  const time = done.find((run) => run.data);
  const totalSources = new Map(
    done.map((run) => [
      run.measure,
      { source: onlyTotals(run.data) ?? undefined, hidden: run.hidden },
    ]),
  );
  const conflicting = done.some(
    (run) => run.data && onlyTotals(run.data) === null,
  );
  const totals = conflicting
    ? query.metrics.map((metric) => unknown(metric, "conflict"))
    : cellsFor(
        query,
        totalSources,
        onlyTotals(time?.data) ?? undefined,
        "total",
      );
  const grouped = new Map(
    done.map((run) => [run.measure, leaves(query, run.data)]),
  );
  const base = time ? grouped.get(time.measure)! : new Map();
  const rows: Row[] = [...base.entries()].map(([id, leaf]) => {
    const sources = new Map(
      done.map((run) => [
        run.measure,
        {
          source: grouped.get(run.measure)?.get(id)?.group,
          hidden: run.hidden,
        },
      ]),
    );
    return {
      key: leaf.key,
      names: leaf.names,
      cells: cellsFor(query, sources, leaf.group, "row"),
    };
  });
  return {
    query,
    rows: rows.sort((a, b) => compareKeys(a, b, query.by)),
    totals,
  };
}
