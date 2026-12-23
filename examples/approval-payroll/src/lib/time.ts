import {
  distinctNames,
  forEachRecord,
  listAll,
  timeEntriesIn,
} from "@apet97/clockify-addon-sdk/define";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import type { Context } from "../generated/context.js";
import { bounds, periodOf, type Line } from "./periods.js";

type Clockify = Pick<
  Context["jobs.prepare"]["clockify"],
  "users" | "timeEntries"
>;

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

/** The digest of a person without entries in the period. */
export const EMPTY = hex("");

/**
 * One person's line for each of these periods, from every entry that starts in it. The periods follow one another, the
 * first one first. The digest covers each entry's ID, start, end and billable flag, so any edit, deletion or new entry
 * changes it. A running timer counts 0 seconds. Breaks, holidays and time off are entries of another type and are left
 * out.
 */
async function linesIn(
  clockify: Pick<Clockify, "timeEntries">,
  starts: readonly string[],
  user: { readonly id: string; readonly name: string },
): Promise<ReadonlyMap<string, Line>> {
  const facts = new Map(starts.map((start) => [start, [] as string[]]));
  const seconds = new Map(starts.map((start) => [start, 0]));
  // Clockify reads the bounds of an entry list as wall-clock time in the installing user's time zone, so the two
  // instants of the span sent as they are would lose or gain hours at each end. timeEntriesIn asks for a wider span
  // and keeps the entries that start in it.
  for await (const entry of timeEntriesIn(
    clockify,
    {
      start: new Date(bounds(starts[0]!).from).toISOString(),
      end: new Date(bounds(starts.at(-1)!).to).toISOString(),
    },
    { userId: user.id, running: true, types: ["REGULAR"] },
  )) {
    const began = Date.parse(entry.timeInterval.start);
    const end = entry.timeInterval.end ?? null;
    const start = periodOf(began);
    if (end)
      seconds.set(
        start,
        seconds.get(start)! + Math.round((Date.parse(end) - began) / 1000),
      );
    facts
      .get(start)!
      .push(
        [entry.id, entry.timeInterval.start, end ?? "running", entry.billable]
          .map(String)
          .join("|"),
      );
  }
  return new Map(
    starts.map((start) => [
      start,
      {
        userId: user.id,
        name: user.name,
        seconds: seconds.get(start)!,
        digest: hex(facts.get(start)!.sort().join("\n")),
      },
    ]),
  );
}

/** One person's line for a period. */
export async function lineOf(
  clockify: Pick<Clockify, "timeEntries">,
  start: string,
  user: { readonly id: string; readonly name: string },
): Promise<Line> {
  return (await linesIn(clockify, [start], user)).get(start)!;
}

/** The lines that Clockify gave for each period, the people whose time it did not give, and the first error. */
export interface LinesRead {
  readonly lines: ReadonlyMap<string, readonly Line[]>;
  readonly unread: ReadonlySet<string>;
  readonly error?: unknown;
}

/**
 * Each person's line for each of these periods, which follow one another. It asks once for all the time of a person: in a
 * company of 2,000 people a request for each week would be 52,000 requests for half a year. People without time are left
 * out. One person's error stops no other person.
 */
export async function readLines(
  clockify: Clockify,
  starts: readonly string[],
): Promise<LinesRead> {
  const lines = new Map(starts.map((start) => [start, [] as Line[]]));
  const users = await listAll(clockify.users.list, {
    status: "ALL",
    "include-roles": false,
  });
  const labels = distinctNames(users);
  const unread = new Set(users.map(({ id }) => id));
  try {
    await forEachRecord(users, async (user) => {
      const read = await linesIn(clockify, starts, user);
      unread.delete(user.id);
      const label = labels.get(user.id);
      for (const [start, line] of read)
        if (line.digest !== EMPTY)
          lines
            .get(start)!
            .push(label === line.name ? line : { ...line, label });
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
  const { lines, unread, error } = await readLines(clockify, [start]);
  if (unread.size) throw error;
  return lines.get(start)!;
}
