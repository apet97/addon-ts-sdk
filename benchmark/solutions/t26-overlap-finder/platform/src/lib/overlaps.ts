import {
  isAdmin,
  timeEntriesIn,
  type TimeWindow,
} from "@apet97/clockify-addon-sdk/define";
import type { Context } from "../generated/context.js";

/** A finished entry with its times in milliseconds. */
export interface Span {
  readonly id: string;
  readonly description: string;
  readonly start: number;
  readonly end: number;
}

/** Two entries of one person that share some time. */
export interface Overlap {
  readonly userId: string;
  readonly first: Span;
  readonly second: Span;
  readonly minutes: number;
}

/** Each overlapping pair of entries that start in the window. Only an admin gets the pairs of other people. */
export async function findOverlaps(
  ctx: Pick<Context["components.overlaps"], "claims" | "clockify" | "userId">,
  window: TimeWindow,
): Promise<Overlap[]> {
  const people = isAdmin(ctx) ? {} : { userId: ctx.userId };
  const spans = new Map<string, Span[]>();
  for await (const entry of timeEntriesIn(ctx.clockify, window, {
    ...people,
    types: "all",
  })) {
    const list = spans.get(entry.userId) ?? [];
    const { start, end } = entry.timeInterval;
    list.push({
      id: entry.id,
      description: entry.description ?? "",
      start: Date.parse(start),
      end: Date.parse(end!),
    });
    spans.set(entry.userId, list);
  }
  const overlaps: Overlap[] = [];
  for (const [userId, list] of spans) {
    list.sort((a, b) => a.start - b.start || a.end - b.end);
    for (const [i, first] of list.entries())
      for (const second of list.slice(i + 1)) {
        if (second.start >= first.end) break;
        const shared = Math.min(first.end, second.end) - second.start;
        if (shared <= 0) continue; // an empty entry covers no time
        const minutes = Math.floor(shared / 60_000);
        overlaps.push({ userId, first, second, minutes });
      }
  }
  return overlaps;
}
