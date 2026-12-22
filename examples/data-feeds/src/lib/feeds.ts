import type { WorkspaceData } from "@apet97/clockify-addon-sdk/define";
import { startOfDayIn } from "@apet97/clockify115-sdk/dates";
import { iterPages } from "@apet97/clockify115-sdk/iter";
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

/** The kit storage collection of feed definitions, keyed by feed ID. Uninstall deletes it. */
export const FEEDS = "feeds";
export const MAX_FEEDS = 100;
const MAX_DAYS = 366;
const DAY_MS = 86_400_000;
const ID = /^[0-9a-f]{24}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const ADMIN_ROLES = new Set(["WORKSPACE_OWN", "WORKSPACE_ADMIN"]);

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

/** Today's date in a time zone. */
export function localDay(now: number, timeZone: string) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

export interface FeedInput {
  readonly name: string;
  readonly metrics: string;
  readonly by: string;
  readonly range: string;
  readonly days: number;
  readonly from: string;
  readonly through: string;
  readonly timeZone: string;
  readonly projects: string;
  readonly clients: string;
  readonly users: string;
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
  const metrics = list(input.metrics);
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
  } else if (input.range === "fixed") {
    const [from, through] = [input.from.trim(), input.through.trim()];
    if (!validDay(from, "UTC") || !validDay(through, "UTC"))
      errors.from = "Enter both days as YYYY-MM-DD.";
    else if (
      through < from ||
      Date.parse(through) - Date.parse(from) >= MAX_DAYS * DAY_MS
    )
      errors.through = `Enter a range of 1 to ${MAX_DAYS} days.`;
    else range = { kind: "fixed", from, through };
  } else errors.range = "Choose last or fixed.";
  const where: Record<string, string[]> = {};
  for (const field of ["projects", "clients", "users"] as const) {
    const ids = list(input[field]);
    if (ids.some((id) => !ID.test(id)))
      errors[field] = "Enter Clockify IDs separated by commas.";
    else if (ids.length) where[field] = [...new Set(ids)];
  }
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
          from: addDays(localDay(now, feed.timeZone), 1 - feed.range.days),
          through: localDay(now, feed.timeZone),
          timeZone: feed.timeZone,
        };
  return { metrics: feed.metrics, by: feed.by, period, where: feed.where };
}

export async function feeds(storage: WorkspaceData) {
  const all: FeedDefinition[] = [];
  let after: string | undefined;
  do {
    const page = await storage.list<FeedDefinition>(FEEDS, { after });
    all.push(...page.items.map(({ value }) => value));
    after = page.next;
  } while (after);
  return all;
}

type ListUsers = (request: {
  readonly "include-roles": boolean;
  readonly status?: "ACTIVE";
  readonly page?: number;
  readonly "page-size"?: number;
}) => PromiseLike<
  readonly {
    readonly id?: string;
    readonly status?: string;
    readonly roles?: unknown;
  }[]
>;

/**
 * Whether a user is still an active admin or owner of the workspace. A feed serves nothing otherwise, so it never
 * shows more than the admin who defined it could see today. A workspace with more users than the pages read counts
 * as no access, never as access.
 */
export async function ownerHasAccess(listUsers: ListUsers, owner: string) {
  for await (const page of iterPages(
    (request: Parameters<ListUsers>[0]) => listUsers(request),
    { "include-roles": true, status: "ACTIVE" },
    { pageSize: 200, maxPages: 50 },
  ))
    for (const user of page.items) {
      if (user.id !== owner) continue;
      const roles = Array.isArray(user.roles) ? user.roles : [];
      return (
        user.status === "ACTIVE" &&
        roles.some((binding: unknown) =>
          ADMIN_ROLES.has(String((binding as { role?: unknown } | null)?.role)),
        )
      );
    }
  return false;
}
