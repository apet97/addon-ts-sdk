import {
  csv,
  dayWindow,
  entryHours,
  projectNames,
  round,
  timeEntriesIn,
  userNames,
  type HttpResult,
} from "@apet97/clockify-addon-sdk/define";
import { dayIn } from "@apet97/clockify115-sdk/dates";
import type { Context } from "../generated/context.js";
import type { FeedDefinition } from "./feeds.js";

const DAY_MS = 86_400_000;
const COLUMNS = ["date", "user", "project", "description", "hours"];

const addDays = (day: string, days: number) =>
  new Date(Date.parse(day) + days * DAY_MS).toISOString().slice(0, 10);

/** The CSV file of an export: one line for each finished entry, oldest first. The header is always there. */
export async function csvOf(
  clockify: Context["links.feed"]["clockify"],
  { days, timeZone }: FeedDefinition,
  now: number,
): Promise<HttpResult> {
  const today = dayIn(now, timeZone);
  const window = dayWindow(addDays(today, -days), addDays(today, -1), timeZone);
  const users = await userNames(clockify);
  const projects = await projectNames(clockify);
  const entries = [];
  for await (const entry of timeEntriesIn(clockify, window, {
    types: ["REGULAR"],
  }))
    entries.push({ entry, start: Date.parse(entry.timeInterval.start) });
  entries.sort(
    (a, b) => a.start - b.start || a.entry.id.localeCompare(b.entry.id),
  );
  const lines = entries.map(({ entry, start }) => [
    dayIn(start, timeZone),
    users.get(entry.userId) ?? entry.userId,
    entry.projectId ? (projects.get(entry.projectId) ?? entry.projectId) : "",
    entry.description ?? "",
    // The other tool adds up the lines. Two decimals make 40 entries of 10 minutes 6.80 hours in place of 6.67.
    round(entryHours(entry), 6),
  ]);
  return csv(COLUMNS, lines);
}
