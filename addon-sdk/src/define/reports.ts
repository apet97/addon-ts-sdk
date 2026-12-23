import type { IterOptions } from "@apet97/clockify115-sdk/iter";
import { IncompleteResponseError } from "../clockify115/guard";
import { paging } from "../generated/behavior-policy";
import { startOfDayIn } from "./days";
import { httpResponse, type HttpResult } from "./responses";
import { windowOfDays, type TimeWindow } from "./inputs";
import { once } from "../shared/once";

const loadDates = /* @__PURE__ */ once(() => import("@apet97/clockify115-sdk/dates"));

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

/** The largest page that every Clockify list accepts. */
const PAGE_SIZE = paging.cap;
/**
 * The kit's own limit, not one of Clockify's: it ends a walk through a list that never ends, for example when a server
 * answers each page number with a full page. A job that needs a longer list reads it in parts, such as one month after
 * the other.
 */
const MAX_PAGES = 1000;

/** Page options that make a list complete or fail: a partial page or a list past 200,000 rows throws. */
export const COMPLETE_LIST: IterOptions = Object.freeze({
  pageSize: PAGE_SIZE,
  maxPages: MAX_PAGES,
  onTruncated() {
    throw new Error(`The list has more than ${PAGE_SIZE * MAX_PAGES} rows.`);
  },
  onPartialPage({ page }: { page: number }) {
    throw new IncompleteResponseError(`Page ${page} of the list came back incomplete. Try again.`);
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
const ENTRY_TYPES: readonly EntryType[] = ["REGULAR", "BREAK", "HOLIDAY", "TIME_OFF"];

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
  /**
   * Include the running timers that started in the window (their `timeInterval.end` is null). Off by default. A timer that
   * started earlier is not among them, however long it has run: `listAll(ctx.clockify.timeEntries.listInProgress)` reads
   * every timer that runs now, for all users at once.
   */
  readonly running?: boolean;
}

/** Entry options that name the users, so that `timeEntriesIn` does not list them. */
type NamedUsers = EntryOptions &
  ({ readonly userId: string } | { readonly userIds: readonly string[] });

/**
 * Every time entry that starts in `window` (start inclusive, end exclusive), whatever time zone Clockify reads
 * the bounds in, each once. An entry that began before the window is not among them, also when it ended in it: for work
 * over midnight, begin the window some days earlier. `types` says which entries: breaks, holidays and time off are entries
 * too. It skips running timers by default. With `userId` or `userIds` it needs only `timeEntries.listForUser` in `uses`. Without them it reads
 * every user's entries, which also needs `users.list`. That includes people who were deactivated, whose entries still
 * count. Clockify documents that its list leaves out limited and deleted accounts: pass their `userIds` to read their
 * entries. A list that comes back incomplete throws, and so does an entry of a type that the kit does not know when `types`
 * names some.
 *
 * The entries come user by user. It reads 8 users at the same time. Each one costs a request at least, and a workspace has
 * 40 a second, so 300 users take about 8 seconds: a page for more people belongs on a projection or on what a job stored.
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
  const { entriesStartingIn } = await loadDates();
  const entriesOf = (userId: string) =>
    entriesStartingIn(
      clockify.timeEntries as never,
      userId,
      window,
      COMPLETE_LIST,
    ) as unknown as AsyncIterable<E>;
  let ended = false;
  const wholeList = async (userId: string) => {
    const entries: E[] = [];
    for await (const entry of entriesOf(userId)) {
      if (ended) break;
      entries.push(entry);
    }
    return entries;
  };
  const people = [...new Set(users)];
  const seen = new Set<string>();
  try {
    // One user comes page by page, so a caller that stops early reads no page too many.
    for await (const entries of people.length > 1
      ? inOrder(people, wholeList)
      : people.map(entriesOf))
      for await (const item of entries) {
        if (!options.running && !item.timeInterval?.end) continue;
        if (types !== "all" && !types.includes(entryType(item))) continue;
        if (item.id !== undefined) {
          if (seen.has(item.id)) continue;
          seen.add(item.id);
        }
        yield item;
      }
  } finally {
    ended = true;
  }
}

/** The type of an entry. An unknown one throws: without it, a total would be too small and nobody would know. */
function entryType({ id, type }: Entry): EntryType {
  const known = ENTRY_TYPES.find((name) => name === (type ?? "REGULAR"));
  if (!known)
    throw new Error(
      `Time entry ${id} has the type ${type}. The kit knows ${ENTRY_TYPES.join(", ")}.`,
    );
  return known;
}

/**
 * How many reads of the kit are under way at the same time. With answers in 200 ms, 8 fill the budget of 40 requests a
 * second, and a webhook that arrives meanwhile has 8 requests before it, not those of all users.
 */
const READS_AT_ONCE = 8;

/** What `read` gives for each item, in the order of the items. */
export async function* inOrder<T, R>(
  items: Iterable<T>,
  read: (item: T) => Promise<R>,
): AsyncGenerator<R, void, void> {
  const reads: Promise<R>[] = [];
  for (const item of items) {
    const next = read(item);
    // A failed read throws below, when its turn comes. Until then nobody waits for it.
    next.catch(() => undefined);
    if (reads.push(next) === READS_AT_ONCE) yield await (reads.shift() as Promise<R>);
  }
  for (const read of reads) yield await read;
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

interface ProjectRow {
  readonly id: string;
  readonly name?: string;
  readonly clientName?: string | null;
}

/**
 * A map from project ID to project name, archived projects included (`projects.list` in `uses`), to label records. Two
 * projects with the same name get their client added, such as `Site (Acme)` and `Site (no client)`: Clockify has no two
 * with one name and one client. Look up a missing project as you need it, such as `names.get(id) ?? "No project"`.
 */
export async function projectNames(clockify: {
  readonly projects: { list(request: never): PromiseLike<readonly ProjectRow[]> };
}): Promise<Map<string, string>> {
  const projects = await listAll(clockify.projects.list as Lister<object, ProjectRow>);
  const once = new Set<string>();
  const shared = new Set<string>();
  for (const { name = "" } of projects) (once.has(name) ? shared : once).add(name);
  return new Map(
    projects.map(({ id, name = "", clientName }) => [
      id,
      name && shared.has(name) ? `${name} (${clientName || "no client"})` : name,
    ]),
  );
}

/**
 * The workspace's default currency code, such as "USD" (`workspaces.get` in `uses`), or "" when the workspace names none.
 * An amount can have another currency, because a client can have its own: an `hourlyRate` names its `currency` beside
 * the `amount`, which is in minor units (5000 is 50.00). Use this code only for an amount that names none.
 * With "", show the plain number: `Intl.NumberFormat` with `style: "currency"` throws for an empty code.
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
    ""
  );
}

type Cell = string | number | boolean | null | undefined;

function cell(value: Cell): string {
  const formula = typeof value === "string" && /^[=+\-@\t\r]/.test(value);
  const text = `${formula ? "'" : ""}${value ?? ""}`;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** The `content-disposition` of a download. A header holds only ASCII, so another name goes in `filename*` (RFC 6266). */
function attachment(filename: string): string {
  const plain = filename.replace(/["\\\p{Cc}\p{Cs}]/gu, "_");
  const ascii = plain.replace(/[^\x20-\x7e]/g, "_");
  const encoded = encodeURIComponent(plain).replace(
    /['()*]/g,
    (sign) => "%" + sign.charCodeAt(0).toString(16).toUpperCase(),
  );
  return `attachment; filename="${ascii}"${ascii === plain ? "" : `; filename*=UTF-8''${encoded}`}`;
}

/**
 * A CSV file response (RFC 4180, `\n` line ends, UTF-8): the header row, then one line per row. With
 * `filename`, browsers download it under that name, and the page script saves it when an action returns it.
 *
 * A spreadsheet runs a text that starts with `=`, `+`, `-`, `@`, a tab or a carriage return as a formula, and people
 * write such texts in Clockify. The file has an apostrophe before it. Pass a number as a number: it stays as it is.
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
        "content-disposition": attachment(filename),
      }),
    },
    body: lines.join("\n") + "\n",
  });
}
