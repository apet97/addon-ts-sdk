import type { IterOptions } from "@apet97/clockify115-sdk/iter";
import { startOfDayIn } from "./days";
import { httpResponse, type HttpResult } from "./responses";
import { windowOfDays, type TimeWindow } from "./inputs";
import { once } from "../shared/once";

// The optional peer loads on use, not at import, so `/define` starts without it.
const loadIter = /* @__PURE__ */ once(() => import("@apet97/clockify115-sdk/iter"));

type Page<Item> = PromiseLike<
  | (readonly Item[] & { readonly page?: unknown })
  | { readonly page: unknown; readonly items: readonly Item[] }
>;
type Lister<Request, Item> = (request: Request) => Page<Item>;
type Without<Request> = Omit<Request, "page" | "page-size">;
type ItemOf<L> = L extends (request: never) => PromiseLike<infer R>
  ? R extends readonly (infer I)[]
    ? I
    : R extends { readonly items: readonly (infer I)[] }
      ? I
      : never
  : never;
type RequestOf<L> = L extends (request: infer R) => unknown ? R : never;

/**
 * The instants that bound the calendar days `from` through `to` (both inclusive, YYYY-MM-DD) in a time
 * zone: from local midnight at the start of `from` to local midnight after `to`. A day is 23 or 25 hours
 * long across a daylight-saving change. Throws HttpError 400 for a day that is not in the calendar, `to`
 * before `from`, or an unknown time zone, so a handler can pass request values straight in.
 */
export function dayWindow(from: string, to: string = from, timeZone = "UTC"): TimeWindow {
  return windowOfDays(startOfDayIn, from, to, timeZone);
}

const PAGE_SIZE = 200;
const MAX_PAGES = 1000;

/** Page options that make a list complete or fail: a partial page or a list past 200,000 rows throws. */
export const COMPLETE_LIST: IterOptions = Object.freeze({
  pageSize: PAGE_SIZE,
  maxPages: MAX_PAGES,
  onTruncated() {
    throw new Error(`The list has more than ${PAGE_SIZE * MAX_PAGES} rows.`);
  },
  onPartialPage({ page }: { page: number }) {
    throw new Error(`Page ${page} of the list came back incomplete. Try again.`);
  },
});

/**
 * Every item of a paged Clockify list, such as `await listAll(ctx.clockify.tags.list)`. It reads 200 rows a
 * page and throws rather than return a partial list. Pass the request without `page` and `page-size`.
 */
export async function listAll<L extends Lister<never, unknown>>(
  list: L,
  request?: Without<RequestOf<L>>,
): Promise<ItemOf<L>[]> {
  const items: ItemOf<L>[] = [];
  const { iterAll } = await loadIter();
  for await (const item of iterAll(
    list as unknown as Lister<object, ItemOf<L>>,
    (request ?? {}) as object,
    COMPLETE_LIST,
  ))
    items.push(item);
  return items;
}

/** The kinds of time entry that Clockify has. Working time is `REGULAR`. */
export type EntryType = "REGULAR" | "BREAK" | "HOLIDAY" | "TIME_OFF";

type Entry = {
  readonly id?: string;
  readonly userId?: string;
  readonly type?: string | null;
  readonly timeInterval?: { readonly start?: string | null; readonly end?: string | null } | null;
};
type EntryReader<E> = {
  readonly timeEntries: { listForUser(request: never): PromiseLike<readonly E[]> };
};
type UserReader = {
  readonly users: {
    list(request: never): PromiseLike<readonly { readonly id: string }[]>;
  };
};

export interface EntryOptions {
  /**
   * Which entries to read: `["REGULAR"]` for working time only, a list of types, or `"all"`. A total of `"all"` counts
   * breaks, holidays and time off as well. The spec's decision `period.entryTypes` holds the answer of the requester.
   */
  readonly types: "all" | readonly [EntryType, ...EntryType[]];
  /** Only this user's entries. Without it or `userIds`, every user that Clockify lists, inactive ones too. */
  readonly userId?: string;
  /** Only these users' entries. */
  readonly userIds?: readonly string[];
  /** Include running timers (their `timeInterval.end` is null). Off by default. */
  readonly running?: boolean;
}

/** Entry options that name the users, so that `timeEntriesIn` does not list them. */
type NamedUsers = EntryOptions &
  ({ readonly userId: string } | { readonly userIds: readonly string[] });

/**
 * Every time entry that starts in `window` (start inclusive, end exclusive), whatever time zone Clockify reads
 * the bounds in, each once. `types` says which entries: breaks, holidays and time off are entries too. It skips running
 * timers by default. With `userId` or `userIds` it needs only `timeEntries.listForUser` in `uses`. Without them it reads
 * every user's entries, which also needs `users.list`. That includes people who were deactivated, whose entries still
 * count. Clockify documents that its list leaves out limited and deleted accounts: pass their `userIds` to read their
 * entries. A list that comes back incomplete throws.
 */
export function timeEntriesIn<E extends Entry>(
  clockify: EntryReader<E>,
  window: TimeWindow,
  options: NamedUsers,
): AsyncGenerator<E, void, void>;
export function timeEntriesIn<E extends Entry>(
  clockify: EntryReader<E> & UserReader,
  window: TimeWindow,
  options: EntryOptions,
): AsyncGenerator<E, void, void>;
export async function* timeEntriesIn<E extends Entry>(
  clockify: EntryReader<E> & Partial<UserReader>,
  window: TimeWindow,
  // The types require `types`. A JavaScript caller without it reads every type.
  options: Partial<EntryOptions> = {},
): AsyncGenerator<E, void, void> {
  let users = options.userIds ?? (options.userId !== undefined ? [options.userId] : undefined);
  if (!users) {
    if (!clockify.users)
      throw new TypeError("Add users.list to uses, or pass userId or userIds to timeEntriesIn.");
    users = (
      await listAll(
        clockify.users.list as Lister<{ status: string; "include-roles": boolean }, { id: string }>,
        {
          status: "ALL",
          "include-roles": false,
        },
      )
    ).map((user) => user.id);
  }
  const { types = "all" } = options;
  const { entriesStartingIn } = await import("@apet97/clockify115-sdk/dates");
  const seen = new Set<string>();
  for (const userId of new Set(users))
    for await (const entry of entriesStartingIn(
      clockify.timeEntries as never,
      userId,
      window,
      COMPLETE_LIST,
    )) {
      const item = entry as unknown as E;
      if (!options.running && !item.timeInterval?.end) continue;
      if (types !== "all" && !types.some((type) => type === (item.type ?? "REGULAR"))) continue;
      if (item.id !== undefined) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
      }
      yield item;
    }
}

/** The milliseconds a finished entry lasted, or 0 for a running or malformed one. */
export function entryMilliseconds(entry: Entry): number {
  const start = Date.parse(entry.timeInterval?.start ?? "");
  const end = Date.parse(entry.timeInterval?.end ?? "");
  return Number.isFinite(start) && Number.isFinite(end) && end > start ? end - start : 0;
}

/**
 * A number of hours as whole milliseconds. Use it for a limit such as 8.2 hours, and compare the result with
 * `entryMilliseconds`: `8.2 * 3_600_000` is 29519999.999999996, so an entry of exactly 8 h 12 min looks longer.
 */
export function hoursToMilliseconds(hours: number): number {
  return Math.round(hours * 3_600_000);
}

/** The hours a finished entry lasted, unrounded. */
export function entryHours(entry: Entry): number {
  return entryMilliseconds(entry) / 3_600_000;
}

/** Round half away from zero to `digits` decimals, without binary drift: round(1.005, 2) is 1.01. */
export function round(value: number, digits = 2): number {
  const factor = 10 ** digits;
  return (Math.sign(value) * Math.round(Math.abs(value) * factor * (1 + Number.EPSILON))) / factor;
}

/**
 * A map from project ID to project name, archived projects included (`projects.list` in `uses`). Look up a
 * missing project as you need it, such as `names.get(id) ?? "No project"`.
 */
export async function projectNames(clockify: {
  readonly projects: {
    list(request: never): PromiseLike<readonly { id: string; name?: string }[]>;
  };
}): Promise<Map<string, string>> {
  const projects = await listAll(
    clockify.projects.list as Lister<object, { id: string; name?: string }>,
  );
  return new Map(projects.map((project) => [project.id, project.name ?? ""]));
}

/**
 * The workspace's default currency code, such as "USD" (`workspaces.get` in `uses`). Clockify amounts such as
 * `hourlyRate.amount` are in minor units of it: 5000 is 50.00.
 */
export async function workspaceCurrency(clockify: {
  readonly workspaces: { get(request?: never): PromiseLike<unknown> };
}): Promise<string> {
  const workspace = (await clockify.workspaces.get()) as {
    currencies?: readonly { code?: string; isDefault?: boolean }[];
    hourlyRate?: { currency?: string } | null;
  };
  return (
    workspace.currencies?.find((currency) => currency.isDefault)?.code ??
    workspace.hourlyRate?.currency ??
    workspace.currencies?.[0]?.code ??
    "USD"
  );
}

type Cell = string | number | boolean | null | undefined;

function cell(value: Cell): string {
  const text = value === null || value === undefined ? "" : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/**
 * A CSV file response (RFC 4180, `\n` line ends, UTF-8): the header row, then one line per row. With
 * `filename`, browsers download it under that name.
 */
export function csv(
  header: readonly string[],
  rows: Iterable<readonly Cell[]>,
  { filename }: { readonly filename?: string } = {},
): HttpResult {
  const lines = [header.map(cell).join(",")];
  for (const row of rows) lines.push(row.map(cell).join(","));
  return httpResponse({
    status: 200,
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "cache-control": "no-store",
      ...(filename !== undefined && {
        "content-disposition": `attachment; filename="${filename.replace(/["\\\r\n]/g, "_")}"`,
      }),
    },
    body: lines.join("\n") + "\n",
  });
}
