import {
  forEachRecord,
  timeEntriesIn,
} from "@apet97/clockify-addon-sdk/define";
import { iterPages, type PaginatedRequest } from "@apet97/clockify115-sdk/iter";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import type { Context } from "../generated/context.js";
import { bounds, type Line } from "./periods.js";

type Clockify = Pick<
  Context["jobs.prepare"]["clockify"],
  "users" | "timeEntries"
>;

const PAGE_SIZE = 50;
const MAX_PAGES = 200;
/** A walk that meets a repeated or skipped page throws, so a partial list never looks like changed time. */
const complete = {
  pageSize: PAGE_SIZE,
  maxPages: MAX_PAGES,
  onPartialPage: ({ page }: { readonly page: number }) => {
    throw new Error(`Page ${page} of a list came back partial.`);
  },
  onTruncated: () => {
    throw new Error(`A list has more than ${MAX_PAGES} pages.`);
  },
};

const hex = (text: string) =>
  bytesToHex(sha256(new TextEncoder().encode(text)));

/** The digest of a period: of each person's line digest, in user order. */
export function combine(lines: readonly Line[]): string {
  return hex(
    [...lines]
      .sort((a, b) => (a.userId < b.userId ? -1 : 1))
      .map((line) => `${line.userId}:${line.digest}`)
      .join("\n"),
  );
}

export async function members(
  clockify: Pick<Clockify, "users">,
): Promise<{ id: string; name: string }[]> {
  const people: { id: string; name: string }[] = [];
  for await (const { items } of iterPages(
    (page: PaginatedRequest) =>
      clockify.users.list({ ...page, "include-roles": false, status: "ALL" }),
    {},
    complete,
  ))
    for (const user of items) people.push({ id: user.id, name: user.name });
  return people;
}

/**
 * One person's line for a period, from every entry that starts in it. The digest covers each entry's ID, start,
 * end and billable flag, so any edit, deletion or new entry changes it. A running timer counts 0 seconds. Breaks,
 * holidays and time off are entries of another type and are left out.
 */
export async function lineOf(
  clockify: Pick<Clockify, "timeEntries">,
  start: string,
  user: { readonly id: string; readonly name: string },
): Promise<Line> {
  const { from, to } = bounds(start);
  const facts: string[] = [];
  let seconds = 0;
  // Clockify reads the bounds of an entry list as wall-clock time in the installing user's time zone, so the two
  // instants of the week sent as they are would lose or gain hours at each end. timeEntriesIn asks for a wider span
  // and keeps the entries that start in the week.
  for await (const entry of timeEntriesIn(
    clockify,
    { start: new Date(from).toISOString(), end: new Date(to).toISOString() },
    { userId: user.id, running: true, types: ["REGULAR"] },
  )) {
    const began = Date.parse(entry.timeInterval.start);
    const end = entry.timeInterval.end ?? null;
    if (end) seconds += Math.round((Date.parse(end) - began) / 1000);
    facts.push(
      [entry.id, entry.timeInterval.start, end ?? "running", entry.billable]
        .map(String)
        .join("|"),
    );
  }
  return {
    userId: user.id,
    name: user.name,
    seconds,
    digest: hex(facts.sort().join("\n")),
  };
}

/** The lines that Clockify gave, the people whose time it did not give, and the first error. */
export interface LinesRead {
  readonly lines: readonly Line[];
  readonly unread: ReadonlySet<string>;
  readonly error?: unknown;
}

/** Each person's line for a period. People without time are left out. One person's error stops no other person. */
export async function readLines(
  clockify: Clockify,
  start: string,
): Promise<LinesRead> {
  const lines: Line[] = [];
  const users = await members(clockify);
  const unread = new Set(users.map(({ id }) => id));
  try {
    await forEachRecord(users, async (user) => {
      const line = await lineOf(clockify, start, user);
      unread.delete(user.id);
      if (line.seconds > 0 || line.digest !== EMPTY) lines.push(line);
    });
  } catch (error) {
    return { lines, unread, error };
  }
  return { lines, unread };
}

/** Every person's line for a period, or the error of the first person whose time Clockify did not give. */
export async function linesOf(
  clockify: Clockify,
  start: string,
): Promise<readonly Line[]> {
  const { lines, unread, error } = await readLines(clockify, start);
  if (unread.size) throw error;
  return lines;
}

/** The digest of a person without entries in the period. */
export const EMPTY = hex("");
