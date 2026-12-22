import {
  entryMilliseconds,
  projectNames,
  timeEntriesIn,
  userNames,
  type TimeWindow,
} from "@apet97/clockify-addon-sdk/define";
import type { Context } from "../generated/context.js";
import { mostTimeFirst, subjectOf, type Subject } from "./subjects.js";

/** The hours of one person or one project. */
export interface Line {
  readonly subject: Subject;
  readonly seconds: number;
}

export interface TeamReport {
  readonly people: readonly Line[];
  readonly projects: readonly Line[];
  readonly seconds: number;
}

/** Add up the working time of everybody that starts in the window. */
export async function teamReport(
  clockify: Context["components.report"]["clockify"],
  window: TimeWindow,
): Promise<TeamReport> {
  const people = new Map<string | null, number>();
  const projects = new Map<string | null, number>();
  let total = 0;
  for await (const entry of timeEntriesIn(clockify, window, {
    types: ["REGULAR"],
  })) {
    const time = entryMilliseconds(entry);
    const project = entry.projectId || null;
    total += time;
    people.set(entry.userId, (people.get(entry.userId) ?? 0) + time);
    projects.set(project, (projects.get(project) ?? 0) + time);
  }
  const lines = (
    sums: ReadonlyMap<string | null, number>,
    names: ReadonlyMap<string, string>,
  ) =>
    [...sums]
      .map(([id, time]) => ({
        subject: subjectOf(id, names),
        seconds: time / 1000,
      }))
      .sort(mostTimeFirst);
  return {
    people: lines(people, await userNames(clockify)),
    projects: lines(projects, await projectNames(clockify)),
    seconds: total / 1000,
  };
}
