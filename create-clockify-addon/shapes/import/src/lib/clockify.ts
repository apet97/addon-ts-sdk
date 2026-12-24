import {
  classifyClockifyFailure,
  type ClockifyFailure,
} from "@apet97/clockify-addon-sdk/clockify115";
import { policy } from "@apet97/clockify115-sdk/behavior";
import { entriesStartingIn } from "@apet97/clockify115-sdk/dates";
import { iterPages, type IterOptions } from "@apet97/clockify115-sdk/iter";
import { requiredEntryFields } from "@apet97/clockify115-sdk/timer";
import type { Context } from "../generated/context.js";
import {
  entryKey,
  workKey,
  type Directory,
  type Entry,
  type Named,
} from "./rows.js";

const LIST_PAGE_SIZE = policy.addon.directorySize;
const MAX_LIST_PAGES = policy.addon.directoryPages;
const MAX_LISTED = LIST_PAGE_SIZE * MAX_LIST_PAGES;

/** A failure that the page shows to the admin as it is. */
export class ImportFailure extends Error {}

/** What the page says when a Clockify request fails. */
export const FAILURES: Readonly<Record<ClockifyFailure["kind"], string>> = {
  expired:
    "Clockify did not accept the credentials of the add-on. Open the page again.",
  forbidden: "Clockify did not let the add-on read or change these records.",
  restricted: "Clockify does not allow this operation for add-ons.",
  "rate-limited":
    "Clockify received too many requests. Try again in one minute.",
  incomplete: "Clockify sent an incomplete list. Try again later.",
  unavailable: "Clockify did not answer. Try again later.",
};

/**
 * The text that the page shows for a failure, or undefined for a failure of the add-on itself. A rate limit names
 * the wait that Clockify asks for in Retry-After.
 */
export async function failureText(error: unknown): Promise<string | undefined> {
  if (error instanceof ImportFailure) return error.message;
  let failure: ClockifyFailure;
  try {
    failure = await classifyClockifyFailure(error);
  } catch {
    return undefined;
  }
  return failure.kind === "rate-limited" && failure.retryAfterMs !== undefined
    ? `Clockify received too many requests. Try again in ${Math.ceil(failure.retryAfterMs / 1_000)} s.`
    : FAILURES[failure.kind];
}

function complete(tooMany: string): IterOptions {
  return {
    pageSize: LIST_PAGE_SIZE,
    maxPages: MAX_LIST_PAGES,
    onTruncated: () => {
      throw new ImportFailure(tooMany);
    },
    onPartialPage: () => {
      throw new ImportFailure(FAILURES.incomplete);
    },
  };
}

interface Paged {
  readonly page?: number;
  readonly "page-size"?: number;
}

async function all<T>(
  list: (request: Paged) => PromiseLike<readonly T[]>,
  tooMany: string,
): Promise<T[]> {
  const items: T[] = [];
  for await (const page of iterPages(list, {}, complete(tooMany)))
    items.push(...page.items);
  return items;
}

/** Read the users, active projects, active tags and required fields of the workspace. Tasks load for each project on first use. */
export async function readDirectory(
  clockify: Context["actions.preview"]["clockify"],
): Promise<Directory> {
  const [workspace, users, projects, tags] = await Promise.all([
    clockify.workspaces.get(),
    all(
      (request) =>
        clockify.users.list({
          ...request,
          status: "ALL",
          "include-roles": false,
        }),
      `The workspace has more than ${MAX_LISTED} users.`,
    ),
    all(
      (request) => clockify.projects.list({ ...request, archived: false }),
      `The workspace has more than ${MAX_LISTED} active projects.`,
    ),
    all(
      (request) => clockify.tags.list({ ...request, archived: false }),
      `The workspace has more than ${MAX_LISTED} active tags.`,
    ),
  ]);
  const tasks = new Map<string, Promise<readonly Named[]>>();
  return {
    users: users.map(({ id, name, email, settings }) => ({
      id,
      name,
      email,
      timeZone: settings?.timeZone ?? "UTC",
    })),
    projects,
    tags,
    required: requiredEntryFields(workspace.workspaceSettings),
    tasks(projectId) {
      let found = tasks.get(projectId);
      if (!found) {
        found = all(
          (request) =>
            clockify.tasks.list({ ...request, projectId, "is-active": true }),
          `A project has more than ${MAX_LISTED} active tasks.`,
        );
        tasks.set(projectId, found);
      }
      return found;
    },
  };
}

/** A time entry as the Clockify list returns it. */
export interface ListedEntry {
  readonly id: string;
  readonly description?: string | null;
  readonly projectId?: string | null;
  readonly taskId?: string | null;
  readonly billable?: boolean | null;
  readonly tagIds?: readonly string[] | null;
  readonly timeInterval?: {
    readonly start?: string | null;
    readonly end?: string | null;
  } | null;
}

/** The time-entry list of a handler's Clockify client (`timeEntries.listForUser` in its `uses`). */
type EntryList = Parameters<typeof entriesStartingIn>[0];

/** The key of a listed entry, comparable with entryKey of an import row. */
export function listedKey(userId: string, entry: ListedEntry): string {
  return entryKey({
    userId,
    start: entry.timeInterval?.start ?? "",
    end: entry.timeInterval?.end ?? "",
    description: entry.description,
    projectId: entry.projectId,
    taskId: entry.taskId,
  });
}

/**
 * Every entry of a user that starts in the window. Clockify reads the bounds of the list in the installing user's time
 * zone, so entriesStartingIn asks for a wider span and keeps the entries that start in the window.
 */
export function entriesIn(
  timeEntries: EntryList,
  userId: string,
  window: { readonly start: string; readonly end: string },
): AsyncGenerator<ListedEntry> {
  return entriesStartingIn(
    timeEntries,
    userId,
    window,
    complete(
      `A user has more than ${MAX_LISTED} time entries near the times of the file. Split the file by period.`,
    ),
  );
}

/** What an entry in Clockify means for an import row: it is there already, or it is there with another end. */
export type Existing =
  | { readonly outcome: "exists"; readonly entryId: string }
  | { readonly outcome: "invalid"; readonly problem: string };

/**
 * What Clockify now has for each of these import rows. The entry of a row that was corrected in the file has another end.
 * A new entry beside it would count the work twice, so a person corrects it in Clockify. An incomplete list throws.
 */
export async function existingEntries(
  timeEntries: EntryList,
  entries: readonly Entry[],
): Promise<(entry: Entry) => Existing | undefined> {
  const spans = new Map<string, { first: number; last: number }>();
  for (const { userId, start } of entries) {
    const time = Date.parse(start);
    const span = spans.get(userId) ?? { first: time, last: time };
    spans.set(userId, {
      first: Math.min(span.first, time),
      last: Math.max(span.last, time),
    });
  }
  const same = new Map<string, string>();
  const ends = new Map<string, string>();
  for (const [userId, { first, last }] of spans)
    for await (const entry of entriesIn(timeEntries, userId, {
      start: new Date(first).toISOString(),
      end: new Date(last + policy.addon.csvWindow).toISOString(),
    })) {
      const { start, end } = entry.timeInterval ?? {};
      // A timer that runs has no end yet.
      if (!start || !end) continue;
      same.set(listedKey(userId, entry), entry.id);
      ends.set(workKey({ ...entry, userId, start, end }), end);
    }
  return (entry) => {
    const entryId = same.get(entryKey(entry));
    if (entryId) return { outcome: "exists", entryId };
    const end = ends.get(workKey(entry));
    return end === undefined
      ? undefined
      : {
          outcome: "invalid",
          problem: `Clockify has this entry with another end: ${end}. Correct the entry in Clockify, because the import does not change it.`,
        };
  };
}

/** One complete search for the entries with the key of an import row. An incomplete list throws. */
export async function findEntries(
  timeEntries: EntryList,
  entry: Entry,
): Promise<ListedEntry[]> {
  const key = entryKey(entry);
  const window = {
    start: entry.start,
    end: new Date(
      Date.parse(entry.start) + policy.addon.csvWindow,
    ).toISOString(),
  };
  const found: ListedEntry[] = [];
  for await (const listed of entriesIn(timeEntries, entry.userId, window))
    if (listedKey(entry.userId, listed) === key) found.push(listed);
  return found;
}

/**
 * The entry that an import row created, when the complete list has exactly one entry with its key and that entry also
 * has the row's billable flag and tags. Two entries, or one that differs, cannot establish which entry the row made.
 */
export function sameEntry(
  found: readonly ListedEntry[],
  entry: Entry,
):
  | { readonly kind: "one"; readonly entry: ListedEntry }
  | { readonly kind: "none" | "many" | "different" } {
  const [only, another] = found;
  if (!only) return { kind: "none" };
  if (another) return { kind: "many" };
  const tags = (ids: readonly string[] | null | undefined) =>
    JSON.stringify([...(ids ?? [])].sort());
  if (
    only.billable !== entry.billable ||
    tags(only.tagIds) !== tags(entry.tagIds)
  )
    return { kind: "different" };
  return { kind: "one", entry: only };
}
