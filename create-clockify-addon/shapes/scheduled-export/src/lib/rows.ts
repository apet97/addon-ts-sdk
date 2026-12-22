import {
  dayWindow,
  entryHours,
  projectNames,
  timeEntriesIn,
  userNames,
} from "@apet97/clockify-addon-sdk/define";
import { dayIn } from "@apet97/clockify115-sdk/dates";
import type { Context } from "../generated/context.js";
import { csvCell } from "./csv-cell.js";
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
): Promise<string> {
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
    entryHours(entry).toFixed(2),
  ]);
  return (
    [COLUMNS, ...lines]
      .map((line) => line.map(csvCell).join(","))
      .join("\r\n") + "\r\n"
  );
}
