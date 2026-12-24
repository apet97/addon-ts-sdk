import { describe, expect, it } from "vitest";
import { checked, timeoutMs } from "./checked-jobs";

const head = `import { entryHours, viewerCalendar } from "@apet97/clockify-addon-sdk/define";
import { localPeriod } from "@apet97/clockify115-sdk/dates";
import { detailedEntries, runTimeReport } from "@apet97/clockify115-sdk/reports";`;

/**
 * What the check says about jobs with this code when the requester gave this answer: the jobs whose code contradicts
 * it, and the text of the finding of each.
 */
async function against(
  [decision, choice]: readonly [decision: string, choice: string],
  jobs: Readonly<Record<string, string>>,
  spec: { readonly uses: readonly string[]; readonly lib?: string },
) {
  const entry = { choice, by: "answered", reason: "The requester said so." };
  const { findings } = await checked(jobs, { head, ...spec, decisions: { [decision]: entry } });
  expect(findings.filter((item) => item.decision !== decision)).toEqual([]);
  expect(findings.filter(({ code }) => code !== "E_DECISION_CONTRADICTED")).toEqual([]);
  return {
    jobs: findings.map(({ item }) => item.replace("jobs.", "")).sort(),
    texts: Object.fromEntries(
      findings.map(({ item, message }) => [item.replace("jobs.", ""), message]),
    ),
  };
}

describe("an add-on whose totals leave out running timers", { timeout: timeoutMs }, () => {
  const uses = ["timeEntries.listForUser", "timeEntries.listInProgress", "timeEntries.delete"];
  const lib = `type Entry = { timeInterval: { start: string; end?: string | null } };
export function lengthOf({ timeInterval: { start, end } }: Entry, now: number) {
  if (!end) return now - Date.parse(start);
  return Date.parse(end) - Date.parse(start);
}
export const isRunning = ({ timeInterval }: Entry) => !timeInterval.end;
export const isLong = (entry: Entry) => entry.timeInterval.start > "2026";
export const record = (value: unknown) => value as Record<string, unknown>;
export const all: number[] = [];
export const first = async (): Promise<Entry> => ({ timeInterval: { start: "" } });`;
  const each = (body: string, running = "true") => `  let total = 0;
  const week = dayWindow("2026-11-02", "2026-11-08", "UTC");
  for await (const entry of timeEntriesIn(ctx.clockify, week, { userId, types: "all", running: ${running} })) {
    const start = Date.parse(entry.timeInterval.start);
    ${body}
  }
  return { total };`;
  const end = "entry.timeInterval.end";

  /** Each of these counts a timer that runs. */
  const counts = {
    choice: each(`total += (${end} ? Date.parse(${end}) : ctx.now()) - start;`),
    text: each(`total += Date.parse(${end} ?? new Date(ctx.now()).toISOString()) - start;`),
    named: each(`const { end } = entry.timeInterval;
    const at = ctx.now();
    total += (end ? Date.parse(end) : at) - start;`),
    variable: each(`let until = ctx.now();
    if (${end}) until = Date.parse(${end});
    total += until - start;`),
    sum: each(`if (${end}) total += Date.parse(${end}) - start;
    else total += ctx.now() - start;`),
    helper: each("total += shared.lengthOf(entry, ctx.now());"),
    // The finished entries come from one read, and the timers from another.
    open: `  const open = await listAll(ctx.clockify.timeEntries.listInProgress);
  if (open.length > 9) return {};
${each(`total += (${end} ? Date.parse(${end}) : ctx.now()) - start;`, "false")}`,
    // Each of these tests an end, and the time of a timer still counts.
    kept: each(`const { end } = entry.timeInterval;
    const hours = (end ? Date.parse(end) : ctx.now()) - start;
    if (!end) {
      total += hours;
      continue;
    }
    total += hours;`),
    late: each(`const { end } = entry.timeInterval;
    const hours = (end ? Date.parse(end) : ctx.now()) - start;
    total += hours;
    if (!end) continue;`),
    listed: each(`const { end } = entry.timeInterval;
    const hours = (end ? Date.parse(end) : ctx.now()) - start;
    if (!end) {
      shared.all.push(hours);
      continue;
    }`),
    handed: each(`const { end } = entry.timeInterval;
    const hours = (end ? Date.parse(end) : ctx.now()) - start;
    if (!end) {
      await ctx.storage.put("hours", userId, { hours });
      continue;
    }
    total += hours;`),
    elsewhere:
      each(`if (!timer.timeInterval.start || !(await shared.first()).timeInterval.end) continue;
    total += (${end} ? Date.parse(${end}) : ctx.now()) - start;`),
    // Neither test sends each timer away.
    helperOther: each(`if (shared.isLong(entry)) continue;
    total += (${end} ? Date.parse(${end}) : ctx.now()) - start;`),
    helperElsewhere: each(`if (shared.isRunning(await shared.first())) continue;
    total += (${end} ? Date.parse(${end}) : ctx.now()) - start;`),
    changedFlag: each(`let running = !${end};
    if (start > 0) running = false;
    if (running) continue;
    total += (${end} ? Date.parse(${end}) : ctx.now()) - start;`),
    warns: each(`const length = (${end} ? Date.parse(${end}) : ctx.now()) - start;
    if (length > 36_000_000) await ctx.storage.put("long", entry.id, { length });`),
    // Neither one can tell a timer from a finished entry.
    number: each("total += start > 0 ? 1 : 0;"),
    edit: each("await ctx.clockify.timeEntries.delete({ timeEntryId: entry.id });"),
  };
  /** Each of these reads the timers and counts none. */
  const leavesOut = {
    zero: each(`if (${end}) total += Date.parse(${end}) - start;`),
    digest: each(`total += [entry.id, ${end} ?? "running"].join("|").length;`),
    kit: each("total += entryHours(entry);"),
    next: each(`if (!${end}) continue;
    total += 1;`),
    length: each(`if (!entry.timeInterval.duration) continue;
    total += 1;`),
    // Code that trusts no answer of Clockify takes the interval apart with a helper of its own.
    parsed: each(`const { end } = shared.record(entry.timeInterval);
    if (end) total += 1;`),
    record: each(`const interval = shared.record(entry.timeInterval);
    if (interval["end"]) total += 1;`),
    // The time of a planned entry up to now is no time of a timer.
    planned: each(`if (${end}) total += Math.min(Date.parse(${end}), ctx.now()) - start;`),
    // The timers have a figure of their own, beside the total.
    apart: each(`if (${end}) total += Date.parse(${end}) - start;
    else await ctx.storage.put("open", userId, { length: ctx.now() - start });`),
    age: each(`const age = ${end} ? 0 : ctx.now() - start;
    if (age > 36_000_000) await ctx.storage.put("long", userId, { age });`),
    later: each("total += start > 0 ? 1 : 0;", "ctx.now() > 0"),
    // A warning about a long timer, which then leaves.
    watch: each(`const { end } = entry.timeInterval;
    const length = Date.parse(end ?? new Date(ctx.now()).toISOString()) - start;
    const hours = length / 3_600_000;
    if (!end) {
      if (hours > 10) await ctx.storage.put("long", userId, { hours });
      continue;
    }
    total += hours;`),
    // The rest of a planned entry does not count yet.
    clip: each(`if (!${end}) continue;
    const until = Date.parse(${end}) > ctx.now() ? ctx.now() : Date.parse(${end});
    total += until - start;`),
    clipInside: each(`const until = ${end};
    if (until != null) total += (Date.parse(until) > ctx.now() ? ctx.now() : Date.parse(until)) - start;`),
    clipChoice: each(`const { end } = entry.timeInterval;
    total += end ? (Date.parse(end) > ctx.now() ? ctx.now() : Date.parse(end)) - start : 0;`),
    clipNull: each(`if (null === ${end}) continue;
    total += (Date.parse(${end}) > ctx.now() ? ctx.now() : Date.parse(${end})) - start;`),
    clipType: each(`if (typeof ${end} !== "string") continue;
    total += (Date.parse(${end}) > ctx.now() ? ctx.now() : Date.parse(${end})) - start;`),
    clipFlag: each(`const running = !${end};
    if (running) continue;
    total += (Date.parse(${end}) > ctx.now() ? ctx.now() : Date.parse(${end})) - start;`),
    clipHelper: each(`if (shared.isRunning(entry)) continue;
    total += (Date.parse(${end}) > ctx.now() ? ctx.now() : Date.parse(${end})) - start;`),
    // This read gives no timer, so the clock never counts one.
    finished: each("total += shared.lengthOf(entry, ctx.now());", "false"),
  };

  it("does not count one up to now, and looks for an entry without an end", async () => {
    const found = await against(
      ["period.runningTimers", "skipped"],
      { ...counts, ...leavesOut },
      { uses, lib },
    );
    expect(found.jobs).toEqual(Object.keys(counts).sort());
    expect(found.texts["choice"]).toContain(
      "jobs.choice counts a timer that still runs at src/handlers/jobs.choice.ts:14 (ctx.now() in place of the end that a timer lacks), but decisions.period.runningTimers in addon.spec.json is `skipped`: Only finished entries count.",
    );
    expect(found.texts["choice"]).toContain("Leave running: true out of timeEntriesIn");
    expect(found.texts["helper"]).toContain(
      "at src/lib/shared.ts:3 (now - Date.parse(start) in place",
    );
    expect(found.texts["number"]).toContain(
      "at src/handlers/jobs.number.ts:12 (timeEntriesIn with running: true, and no code here looks for an entry without an end)",
    );
  });

  it("accepts a clock under a comment with a reason", async () => {
    const warns = counts.warns.replace(
      "const length",
      "// running-timers: only for the warning\n    const length",
    );
    const { findings, escapes } = await checked(
      { warns, bare: warns.replace(" only for the warning", "") },
      {
        uses,
        head,
        decisions: { "period.runningTimers": { choice: "skipped", by: "answered" } },
      },
    );
    expect(findings.map(({ item }) => item)).toEqual(["jobs.bare"]);
    expect(findings[0]!.message).toContain("write a // running-timers: <reason> comment");
    expect(escapes).toEqual([
      expect.objectContaining({ item: "jobs.warns", reason: "only for the warning" }),
    ]);
  });

  it("does not count one that a projection keeps", async () => {
    const rows = (body: string) => `  let total = 0;
  for (const row of await projections.entries.rows(ctx, { startedFrom: 0 })) {
    ${body}
  }
  return { total };`;
    const jobs = {
      choice: rows("total += (row.endedAt ?? ctx.now()) - row.startedAt;"),
      named: rows(`const { startedAt, endedAt } = row;
    const end = endedAt === null ? ctx.now() : endedAt;
    total += end - startedAt;`),
      // The finished entries of another read say nothing about the rows.
      both: rows(`total += (row.endedAt ?? ctx.now()) - row.startedAt;`).replace(
        "  let total = 0;",
        each(`total += ${end} ? 1 : 0;`, "false").replace("\n  return { total };", ""),
      ),
      skips: rows("if (row.endedAt !== null) total += row.endedAt - row.startedAt;"),
      clip: rows(`if (row.endedAt === null) continue;
    total += (row.endedAt > ctx.now() ? ctx.now() : row.endedAt) - row.startedAt;`),
    };
    const report = async (choice: string, running: boolean) => {
      const { findings } = await checked(jobs, {
        uses,
        head: 'import { projections } from "../generated/projections.js";',
        projections: { entries: { source: "timeEntries", fields: ["projectId"], running } },
        decisions: { "period.runningTimers": { choice, by: "answered" } },
      });
      return findings
        .filter(({ message }) => message.includes("counts a timer that still runs"))
        .map(({ item }) => item);
    };
    expect(await report("skipped", true)).toEqual(["jobs.choice", "jobs.named", "jobs.both"]);
    // Such a table has no timer.
    expect(await report("skipped", false)).toEqual([]);
  });

  it("may count one for the other answer", async () => {
    const found = await against(["period.runningTimers", "counted"], counts, { uses, lib });
    expect(found.jobs).toEqual([]);
  });
});

describe("the day on which a week starts", { timeout: timeoutMs }, () => {
  const uses = ["users.getCurrentUser", "workspaces.get", "reports.summary"];
  const lib = `import { localPeriod } from "@apet97/clockify115-sdk/dates";
export const weekOf = (day: string) => localPeriod(day, { timeZone: "UTC", period: "week" });
export const dayOf = (day: unknown) =>
  (["MONDAY", "SUNDAY"] as const).find((item) => item === day);`;
  const week = (options: string, before = "") => `  ${before}
  const { from } = localPeriod("2026-11-04", { timeZone: "UTC", ${options} });
  return { from };`;
  const monday = {
    written: week('period: "week", weekStart: "MONDAY"'),
    leftOut: week('period: "week"'),
    named: week('period: "week", weekStart', 'const weekStart = "MONDAY";'),
    spread: week(
      "...calendar",
      'const calendar = { period: "week", weekStart: "MONDAY" } as const;',
    ),
    shared: '  return shared.weekOf("2026-11-04");',
  };
  const sunday = {
    sunday: week('period: "week", weekStart: "SUNDAY"'),
    report: `  await ctx.clockify.reports.summary({
    dateRangeStart: "2026-11-01T00:00:00.000Z",
    dateRangeEnd: "2026-11-30T23:59:59.999Z",
    weekStart: "SUNDAY",
    summaryFilter: { groups: ["WEEK"] },
  });`,
  };
  const viewer = {
    viewer: week(
      'period: "week", weekStart',
      "const { weekStart } = await viewerCalendar(ctx.clockify, {});",
    ),
  };
  const others = {
    settings: week(
      'period: "week", weekStart',
      `const { workspaceSettings } = await ctx.clockify.workspaces.get();
  const weekStart = shared.dayOf(workspaceSettings?.["weekStart"]) ?? "MONDAY";`,
    ),
    // An admin of the add-on picks one of two days.
    picked: week(
      'period: "week", weekStart',
      `const saved = await ctx.storage.get<string>("settings", "week");
  const weekStart = saved?.value === "SUNDAY" ? "SUNDAY" : "MONDAY";`,
    ),
    month: week('period: "month"'),
    day: week(""),
  };
  const jobs = { ...monday, ...sunday, ...viewer, ...others };
  const names = (...groups: object[]) => groups.flatMap((group) => Object.keys(group)).sort();

  it("comes from the workspace where the requester said so", async () => {
    const { jobs: found, texts } = await against(["period.weekStart", "workspace"], jobs, {
      uses,
      lib,
    });
    expect(found).toEqual(names(monday, sunday, viewer));
    expect(texts["written"]).toContain(
      'jobs.written starts each week on Monday at src/handlers/jobs.written.ts:11 (localPeriod with weekStart: "MONDAY"), but decisions.period.weekStart in addon.spec.json is `workspace`',
    );
    expect(texts["written"]).toContain(
      "workspaceSettings.weekStart of ctx.clockify.workspaces.get()",
    );
    expect(texts["leftOut"]).toContain("(localPeriod without weekStart, which is Monday)");
    expect(texts["shared"]).toContain("at src/lib/shared.ts:2");
    expect(texts["report"]).toContain('(a report request with weekStart: "SUNDAY")');
    expect(texts["viewer"]).toContain("starts a week on the day in the viewer's profile");
  });

  it("comes from the profile, or is the day that the requester named", async () => {
    const profile = await against(["period.weekStart", "profile"], jobs, { uses, lib });
    expect(profile.jobs).toEqual(names(monday, sunday));
    expect(profile.texts["written"]).toContain("viewerCalendar(ctx.clockify, ctx.claims)");
    const fixed = await against(["period.weekStart", "monday"], jobs, { uses, lib });
    expect(fixed.jobs).toEqual(names(sunday, viewer));
    expect(fixed.texts["sunday"]).toContain('Pass weekStart: "MONDAY".');
  });
});

describe("a request for a report", { timeout: timeoutMs }, () => {
  const uses = ["reports.detailed", "users.getCurrentUser"];
  const lib = `export const options = { timeZone: "UTC", rounding: true, archived: false } as const;
const at = (day: string, time: string) => \`\${day}T\${time}Z\`;
export const request = (day: string) => ({
  dateRangeStart: at(day, "00:00:00.000"),
  dateRangeEnd: at(day, "23:59:59.999"),
  timeZone: "UTC",
  rounding: true,
  archived: false,
  detailedFilter: { page: 1, pageSize: 1 },
});`;
  const report = (fields: string, before = "", from = "`${day}T00:00:00.000Z`") => `  ${before}
  const day = "2026-11-02";
  const { totals } = await ctx.clockify.reports.detailed({
    dateRangeStart: ${from},
    dateRangeEnd: \`\${day}T23:59:59.999Z\`,
    detailedFilter: { page: 1, pageSize: 1 },
    ${fields}
  });
  return { totals };`;
  /** The three ways to build a request from parts, each with the time zone UTC, rounding and no archived project. */
  const parts = {
    spread: report("...shared.options,"),
    built: `  const { data } = await runTimeReport(shared.request("2026-11-02"), (sent) =>
    ctx.clockify.reports.detailed(sent),
  );
  return { totals: data.totals };`,
  };

  it("names the time zone of the answer", async () => {
    const written = {
      ...parts,
      utc: report('timeZone: "UTC",'),
      berlin: report("timeZone: zone,", 'const zone = "Europe/Berlin";'),
    };
    const viewer = {
      viewer: report("timeZone,", "const { timeZone } = await viewerCalendar(ctx.clockify, {});"),
    };
    const saved = `const saved = await ctx.storage.get<{ timeZone: string }>("settings", "zone");
  const timeZone = saved?.value.timeZone ?? "UTC";`;
    const jobs = {
      ...written,
      ...viewer,
      saved: report("timeZone,", saved),
      // The code gives each row its day later, so the window only has to hold every row.
      wide: report(`// wide-window: each row gets its day in the zone of its person
    timeZone: "UTC",`),
      // Two instants mean the same in UTC, whatever the zone of the days between them.
      instants: report(
        'timeZone: "UTC",',
        `${saved}
  const window = dayWindow("2026-11-02", "2026-11-08", timeZone);`,
        "window.start",
      ),
    };
    const workspace = await against(["period.timeZone", "workspace"], jobs, { uses, lib });
    expect(workspace.jobs).toEqual([...Object.keys(written), "viewer"].sort());
    expect(workspace.texts["utc"]).toContain(
      'jobs.utc reads a period in a time zone written in the code at src/handlers/jobs.utc.ts:16 (a report request with timeZone: "UTC"), but decisions.period.timeZone in addon.spec.json is `workspace`',
    );
    expect(workspace.texts["utc"]).toContain("the time zone that an admin set in the add-on");
    // The finding names the line to change, not the line of the call.
    expect(workspace.texts["built"]).toContain("at src/lib/shared.ts:6");
    const fixed = await against(["period.timeZone", "fixed"], jobs, { uses, lib });
    expect(fixed.jobs).toEqual(["viewer"]);
  });

  it("leaves out archived projects only when the requester said so", async () => {
    const jobs = {
      ...parts,
      active: report("archived: false,"),
      archived: report("archived: true,"),
      both: report(""),
      later: report("archived: ctx.now() > 0,"),
      // One request for each kind of project gives the time on all of them.
      apart: report(
        "archived: false,",
        `const archived = await ctx.clockify.reports.detailed({
    dateRangeStart: "2026-11-02T00:00:00.000Z",
    dateRangeEnd: "2026-11-02T23:59:59.999Z",
    detailedFilter: { page: 1, pageSize: 1 },
    archived: true,
  });
  if (!archived.totals) return {};`,
      ),
    };
    const included = await against(["records.archivedProjects", "included"], jobs, { uses, lib });
    expect(included.jobs).toEqual(["active", "archived", "built", "spread"]);
    expect(included.texts["active"]).toContain(
      "jobs.active leaves out the time on archived projects at src/handlers/jobs.active.ts:16 (a report request with archived: false)",
    );
    expect(included.texts["active"]).toContain("Leave `archived` out of the report request");
    const active = await against(["records.archivedProjects", "active-only"], jobs, { uses, lib });
    expect(active.jobs).toEqual(["archived"]);
  });

  it("rounds only when the requester said so", async () => {
    const jobs = {
      ...parts,
      rounded: report("rounding: true,"),
      exact: report("rounding: false,"),
      leftOut: report(""),
      later: report("rounding: ctx.now() > 0,"),
    };
    const exact = await against(["period.rounding", "exact"], jobs, { uses, lib });
    expect(exact.jobs).toEqual(["built", "rounded", "spread"]);
    expect(exact.texts["rounded"]).toContain("Send rounding: false");
    // The requester's own rule is in words, and can take the hours that Clockify rounded.
    const custom = await against(["period.rounding", "custom"], jobs, { uses, lib });
    expect(custom.jobs).toEqual([]);
    const clockify = await against(["period.rounding", "clockify"], jobs, { uses, lib });
    expect(clockify.jobs).toEqual(["exact"]);
    expect(clockify.texts["exact"]).toContain("Send rounding: true in the report request");
    // This add-on takes only the amounts from the report, and rounds the hours itself by the rule of the workspace.
    const own = `${lib}
import { durationSeconds, roundDuration } from "@apet97/clockify115-sdk/domain";
export const quarter = (seconds: number) => roundDuration(durationSeconds(seconds), durationSeconds(900));`;
    expect((await against(["period.rounding", "clockify"], jobs, { uses, lib: own })).jobs).toEqual(
      [],
    );
  });
});

describe("the rows of a detailed report", { timeout: timeoutMs }, () => {
  const uses = ["reports.detailed"];
  const lib = `import type { ClockifyApi } from "@apet97/clockify115-sdk";
export const sum = ({ timeEntries }: ClockifyApi.DetailedReportResponse) =>
  (timeEntries ?? []).reduce((all, { timeInterval }) => all + (timeInterval?.duration ?? 0), 0);
export interface Row {
  readonly type?: string;
  readonly timeInterval?: { readonly duration?: number };
}
export interface Kind {
  readonly type?: string;
}
export const isWork = (row: Kind) => row.type === "REGULAR";
export const isBreak = ({ type }: Kind) => type === "BREAK";
export type Line = { type: "header"; text: string } | { type: "row"; text: string };
export const text = (lines: readonly Line[]) =>
  lines.map((line) => (line.type === "header" ? line.text.toUpperCase() : line.text)).join();`;
  const rows = (body: string) => `  const report = await ctx.clockify.reports.detailed({
    dateRangeStart: "2026-11-02T00:00:00.000Z",
    dateRangeEnd: "2026-11-08T23:59:59.999Z",
    detailedFilter: { page: 1, pageSize: 1 },
  });
  let total = 0;
  ${body}
  return { total };`;
  const every = {
    helper: rows(
      "for (const row of detailedEntries(report)) total += row.timeInterval?.duration ?? 0;",
    ),
    member: rows(
      "for (const { timeInterval } of report.timeentries ?? []) total += timeInterval?.duration ?? 0;",
    ),
    shared: rows("total += shared.sum(report);"),
    // The type of something else says nothing about a row.
    other: rows(`await ctx.storage.put("columns", "hours", { type: "number" });
  total = detailedEntries(report).length;`),
    noticed: rows(`total = detailedEntries(report).length;
  const last = await ctx.storage.get<{ type: string }>("notices", "last");
  if (last?.value.type === "reached") return {};`),
    message:
      rows(`for (const row of detailedEntries(report)) total += row.timeInterval?.duration ?? 0;
  await ctx.storage.put("text", "last", { text: shared.text([{ type: "row", text: String(total) }]) });`),
  };
  const work = {
    skips: rows(`for (const row of detailedEntries(report)) {
    if ((row["type"] ?? "REGULAR") !== "REGULAR") continue;
    total += row.timeInterval?.duration ?? 0;
  }`),
    pattern: rows(`for (const { type, timeInterval } of detailedEntries(report))
    if (type === "REGULAR") total += timeInterval?.duration ?? 0;`),
    typed: rows(`for (const row of (report.timeentries ?? []) as shared.Row[])
    if (row.type === "REGULAR") total += row.timeInterval?.duration ?? 0;`),
    cast: rows(`for (const { type } of (report.timeentries ?? []) as shared.Kind[])
    if (type === "REGULAR") total += 1;`),
    asked: rows("total = detailedEntries(report).filter((row) => shared.isWork(row)).length;"),
    passed: rows("total = detailedEntries(report).filter(shared.isBreak).length;"),
    // The amounts of the report's own total have no row.
    totals: rows("total = report.totals?.length ?? 0;"),
  };

  it("are working time only when the code looks at their type", async () => {
    const jobs = { ...every, ...work };
    const found = await against(["period.entryTypes", "work"], jobs, { uses, lib });
    expect(found.jobs).toEqual(Object.keys(every).sort());
    expect(found.texts["helper"]).toContain(
      "jobs.helper reads entries of every type at src/handlers/jobs.helper.ts:16 (the rows of a detailed report, and no code here looks at their `type`), but decisions.period.entryTypes in addon.spec.json is `work`",
    );
    expect(found.texts["helper"]).toContain("skip each row whose `type` is another");
    expect(found.texts["shared"]).toContain("at src/lib/shared.ts:2");
    for (const choice of ["all", "chosen"])
      expect(
        (await against(["period.entryTypes", choice], jobs, { uses, lib })).jobs,
        choice,
      ).toEqual([]);
  });
});
