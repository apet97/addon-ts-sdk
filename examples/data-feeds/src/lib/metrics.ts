/**
 * The feed's metric catalog, in one place. The names, units and report measures follow the data layer design
 * (mission/design/W1-D5.md, section 4), so this file can be replaced by the shared catalog of
 * `@apet97/clockify115-sdk` once it ships, without changing the feed definitions stored by admins.
 */
import type { summaryFilter } from "@apet97/clockify115-sdk/reports";

type SummaryGroup = Parameters<typeof summaryFilter>[0][number];

export type Measure = "HIDE_AMOUNT" | "EARNED" | "COST" | "PROFIT";
export type Unit = "count" | "seconds" | "minor";

export interface MetricDefinition {
  readonly label: string;
  readonly unit: Unit;
  /** The report measure that carries the value. HIDE_AMOUNT metrics come from any report. */
  readonly measure: Measure;
}

export const METRICS = {
  entries: { label: "Time entries", unit: "count", measure: "HIDE_AMOUNT" },
  tracked_seconds: {
    label: "Tracked time",
    unit: "seconds",
    measure: "HIDE_AMOUNT",
  },
  billable_seconds: {
    label: "Billable time",
    unit: "seconds",
    measure: "EARNED",
  },
  earned: { label: "Billable amount", unit: "minor", measure: "EARNED" },
  cost: { label: "Cost amount", unit: "minor", measure: "COST" },
  profit: { label: "Profit", unit: "minor", measure: "PROFIT" },
} as const satisfies Readonly<Record<string, MetricDefinition>>;

export type MetricName = keyof typeof METRICS;
export const METRIC_NAMES = Object.keys(METRICS) as MetricName[];

/** The dimensions a feed can group by, with the summary report group of each. */
export const DIMENSIONS = {
  project: "PROJECT",
  user: "USER",
  client: "CLIENT",
} as const satisfies Readonly<Record<string, SummaryGroup>>;

export type DimensionName = keyof typeof DIMENSIONS;

/** Groupings a summary report answers as nested groups, outermost first. */
export const GROUPINGS: readonly (readonly DimensionName[])[] = [
  [],
  ["project"],
  ["user"],
  ["client"],
  ["project", "user"],
  ["client", "project"],
];

/** Why a value is unknown. A subset of the data layer's reasons. */
export type UnknownReason =
  "hidden" | "not-reported" | "currency-missing" | "conflict" | "invalid";

/** The measures to request for a set of metrics: at most one report each. */
export function measuresFor(metrics: readonly MetricName[]): Measure[] {
  const money = new Set<Measure>(
    metrics
      .map((name) => METRICS[name].measure)
      .filter((measure) => measure !== "HIDE_AMOUNT"),
  );
  return money.size ? [...money] : ["HIDE_AMOUNT"];
}
