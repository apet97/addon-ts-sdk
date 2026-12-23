import type { WorkspaceData } from "@apet97/clockify-addon-sdk/define";
import { dayIn, startOfDayIn } from "@apet97/clockify115-sdk/dates";
import {
  GROUPINGS,
  METRICS,
  type DataQuery,
  type DimensionName,
  type Filters,
  type MetricName,
  type Period,
} from "./measure.js";
import type { Format } from "./serialize.js";
import { stored } from "./stored.js";

/** The kit storage collection of feed definitions, keyed by feed ID. Uninstall deletes it. */
export const FEEDS = "feeds";
export const MAX_FEEDS = 100;
const MAX_DAYS = 366;
const DAY_MS = 86_400_000;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export type Range =
  | { readonly kind: "fixed"; readonly from: string; readonly through: string }
  | { readonly kind: "last"; readonly days: number };

/** What an admin defined. The feed serves it with that admin's access, checked at every pull. */
export interface FeedDefinition {
  readonly id: string;
  readonly name: string;
  /** The Clockify user ID of the admin who defined the feed. */
  readonly owner: string;
  readonly createdAt: number;
  readonly metrics: readonly MetricName[];
  readonly by: readonly DimensionName[];
  readonly range: Range;
  readonly timeZone: string;
  readonly where: Filters;
  readonly format: Format;
}

export class FeedInputError extends Error {
  constructor(readonly errors: Readonly<Record<string, string>>) {
    super(Object.values(errors).join(" "));
  }
}

function list(value: string) {
  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function validDay(day: string, timeZone: string) {
  try {
    return DAY.test(day) && Boolean(startOfDayIn(day, timeZone));
  } catch {
    return false;
  }
}

function addDays(day: string, days: number) {
  return new Date(Date.parse(day) + days * DAY_MS).toISOString().slice(0, 10);
}

export interface FeedInput {
  readonly name: string;
  readonly metrics: readonly string[];
  readonly by: string;
  readonly range: string;
  readonly days: number;
  readonly from: string;
  readonly through: string;
  readonly timeZone: string;
  readonly projects: readonly string[];
  readonly clients: readonly string[];
  readonly users: readonly string[];
  readonly format: string;
}

/** Check a submitted definition. Every problem is reported by field. */
export function parseDefinition(
  input: FeedInput,
): Omit<FeedDefinition, "id" | "owner" | "createdAt"> {
  const errors: Record<string, string> = {};
  const name = input.name.trim();
  if (!name || name.length > 100)
    errors.name = "Enter a name of 1 to 100 characters.";
  const { metrics } = input;
  if (
    !metrics.length ||
    new Set(metrics).size !== metrics.length ||
    metrics.some((metric) => !Object.hasOwn(METRICS, metric))
  )
    errors.metrics = `Enter distinct metrics from: ${Object.keys(METRICS).join(", ")}.`;
  const by = input.by === "none" ? [] : list(input.by);
  if (!GROUPINGS.some((known) => known.join(",") === by.join(",")))
    errors.by = `Choose a grouping from: ${GROUPINGS.map((known) => known.join(",") || "none").join("; ")}.`;
  const timeZone = input.timeZone.trim();
  if (!validDay("2000-01-01", timeZone))
    errors.timeZone = "Enter an IANA time zone, such as Europe/Berlin.";
  let range: Range | undefined;
  if (input.range === "last") {
    if (
      !Number.isInteger(input.days) ||
      input.days < 1 ||
      input.days > MAX_DAYS
    )
      errors.days = `Enter from 1 to ${MAX_DAYS} days.`;
    else range = { kind: "last", days: input.days };
    // A day that the feed would not use: the admin forgot to choose the other period.
    if (input.from.trim() || input.through.trim())
      errors.range =
        'Choose "From one day to another" to use the two days, or clear From and Through.';
  } else if (input.range === "fixed") {
    const { from, through } = input;
    if (!validDay(from, "UTC") || !validDay(through, "UTC"))
      errors.from = "Choose both days.";
    else if (
      through < from ||
      Date.parse(through) - Date.parse(from) >= MAX_DAYS * DAY_MS
    )
      errors.through = `Enter a range of 1 to ${MAX_DAYS} days.`;
    else range = { kind: "fixed", from, through };
  } else errors.range = "Choose last or fixed.";
  const where: Record<string, readonly string[]> = {};
  for (const field of ["projects", "clients", "users"] as const)
    if (input[field].length) where[field] = input[field];
  if (input.format !== "json" && input.format !== "csv")
    errors.format = "Choose json or csv.";
  if (Object.keys(errors).length || !range) throw new FeedInputError(errors);
  return {
    name,
    metrics: metrics as MetricName[],
    by: by as DimensionName[],
    range,
    timeZone,
    where,
    format: input.format as Format,
  };
}

/** The query of a feed at one instant: a rolling range ends today in the feed's time zone. */
export function queryOf(feed: FeedDefinition, now: number): DataQuery {
  const period: Period =
    feed.range.kind === "fixed"
      ? {
          from: feed.range.from,
          through: feed.range.through,
          timeZone: feed.timeZone,
        }
      : {
          from: addDays(dayIn(now, feed.timeZone), 1 - feed.range.days),
          through: dayIn(now, feed.timeZone),
          timeZone: feed.timeZone,
        };
  return { metrics: feed.metrics, by: feed.by, period, where: feed.where };
}

export const feeds = (storage: WorkspaceData) =>
  stored<FeedDefinition>(storage, FEEDS);
