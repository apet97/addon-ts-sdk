import { describe, expect, it } from "vitest";
import { checked, timeoutMs } from "./checked-jobs";

describe("a stop that ended another timer", { timeout: timeoutMs }, () => {
  const uses = ["timeEntries.listForUser", "timeEntries.updateForUser"];
  const stop = "await stopTimer(ctx.clockify, timer, { end: ctx.now() })";

  it("is refused while no code looks for it", async () => {
    const jobs = {
      dropped: `${stop};`,
      passedOn: `const { status } = ${stop};\n  return { status };`,
      onlyDone: `const stopped = ${stop};\n  if (stopped.status !== "stopped") throw new Error(stopped.status);`,
      // A type and a comment do nothing when the add-on runs.
      typed: `const result: { status: "other-stopped" | string } = ${stop};\n  // Tell the person after "other-stopped".\n  return { ...result };`,
    };
    const { findings } = await checked(jobs, { uses });
    expect(findings.map(({ code, item }) => [code, item])).toEqual(
      Object.keys(jobs).map((id) => ["E_OTHER_STOPPED", `jobs.${id}`]),
    );
    const { message } = findings[0]!;
    expect(message).toContain("jobs.dropped stops a timer at src/handlers/jobs.dropped.ts:7");
    expect(message).toContain('if (stopped.status === "other-stopped")');
    expect(message).toContain("// other-stopped: <reason>");
  });

  it("is accepted where the code compares the status, also in a table of another file", async () => {
    for (const [code, lib] of [
      [
        `const stopped = ${stop};\n  if (stopped.status === "other-stopped") return { ended: stopped.entry };\n  return {};`,
      ],
      [
        `const { status } = ${stop};\n  switch (status) {\n    case "other-stopped":\n      return { tell: userId };\n    default:\n      return {};\n  }`,
      ],
      [
        `const { status } = ${stop};\n  return { text: shared.texts[status] };`,
        `export const texts: Record<string, string> = { stopped: "Stopped.", "other-stopped": "Your new timer ended." };`,
      ],
    ] as const)
      expect(
        (await checked({ watch: code }, { uses, ...(lib && { lib }) })).findings,
        code,
      ).toEqual([]);
  });

  it("is accepted under a comment with a reason, and listed", async () => {
    const { findings, escapes } = await checked(
      {
        reasoned: `// other-stopped: the add-on runs at night, when nobody starts a timer\n  ${stop};`,
        empty: `// other-stopped:\n  ${stop};`,
      },
      { uses },
    );
    expect(escapes).toEqual([
      expect.objectContaining({
        code: "E_OTHER_STOPPED",
        item: "jobs.reasoned",
        reason: "the add-on runs at night, when nobody starts a timer",
      }),
    ]);
    expect(findings.map(({ code, item }) => [code, item])).toEqual([
      ["E_OTHER_STOPPED", "jobs.empty"],
    ]);
    expect(findings[0]!.message).toContain("other-stopped comment above gives no reason");
  });
});

describe("an add-on that counts running timers", { timeout: timeoutMs }, () => {
  const uses = ["timeEntries.listForUser", "timeEntries.listInProgress", "reports.detailed"];
  const decided = (choice: string) => ({
    decisions: { "period.runningTimers": { choice, by: "answered" } },
  });
  const contradicted = (...items: string[]) =>
    items.map((item) => ["E_DECISION_CONTRADICTED", item, "period.runningTimers"]);
  const found = async (jobs: Record<string, string>, spec: object = {}, choice = "counted") => {
    const { findings } = await checked(jobs, { uses, ...decided(choice), ...spec });
    return {
      items: findings.map(({ code, item, decision }) => [code, item, decision]),
      message: findings[0]?.message,
    };
  };

  const total = (options: string, before = "") => `${before}
  let count = 0;
  const week = dayWindow("2026-11-02", "2026-11-08", "UTC");
  for await (const entry of timeEntriesIn(ctx.clockify, week, ${options})) count += entry ? 1 : 0;
  return { count };`;
  const finished = '{ userId, types: ["REGULAR"] }';
  const listed = "void (await listAll(ctx.clockify.timeEntries.listInProgress));";
  const report = `await ctx.clockify.reports.detailed({
    dateRangeStart: "2026-11-02T00:00:00.000Z",
    dateRangeEnd: "2026-11-08T23:59:59.999Z",
    detailedFilter: { page: 1, pageSize: 1 },
  });`;
  const jobs = {
    finished: total(finished),
    off: total('{ userId, types: ["REGULAR"], running: false }'),
    named: total("options", `const options = ${finished} as const;`),
    // These read the timers too, or the code decides it later. The next one has the timers from before the week.
    running: total('{ userId, types: ["REGULAR"], running: true }'),
    beside: total(finished, listed),
    direct:
      "return { entries: await ctx.clockify.timeEntries.listForUser({ userId, 'page-size': 1 }) };",
    chosen: total('{ userId, types: ["REGULAR"], running: ctx.now() > 0 }'),
    // Another job of this add-on has the timers.
    reported: report,
  };

  it("reads them wherever it reads entries", async () => {
    const { items, message } = await found(jobs);
    expect(items).toEqual(contradicted("jobs.finished", "jobs.off", "jobs.named"));
    expect(message).toContain("timeEntriesIn without running: true");
    expect(message).toContain("skip the entries without an end");
  });

  it("does not take the time from reports alone, which list no timer", async () => {
    const { items, message } = await found({ reported: report });
    expect(items).toEqual(contradicted("jobs.reported"));
    expect(message).toContain("reports.detailed, which lists no running timer");
    expect(message).toContain("timeEntries.listInProgress");
    expect((await found({ reported: report, listed })).items).toEqual([]);
  });

  it("does not keep a copy of finished entries only", async () => {
    const copy = (running: boolean) => ({
      projections: { entries: { source: "timeEntries", running } },
    });
    expect((await found({ reported: report }, copy(false))).items).toEqual(
      contradicted("projections.entries"),
    );
    expect((await found({ reported: report }, copy(true))).items).toEqual([]);
    expect((await found({ listed }, copy(false))).items).toEqual([]);
  });

  it("may read them for the other decision when it leaves them out itself", async () => {
    // A page can list the timers and count each one as zero seconds. decision-readings.test.ts has more of them.
    const skips = `const week = dayWindow("2026-11-02", "2026-11-08", "UTC");
  let count = 0;
  for await (const entry of timeEntriesIn(ctx.clockify, week, { userId, types: ["REGULAR"], running: true }))
    if (entry.timeInterval.end) count += 1;
  return { count };`;
    const { items } = await found({ ...jobs, skips }, {}, "skipped");
    expect(items).toEqual(contradicted("jobs.running"));
  });
});

describe("a timer that began before the period", { timeout: timeoutMs }, () => {
  const uses = [
    "timeEntries.listForUser",
    "timeEntries.listInProgress",
    "timeEntries.get",
    "timeEntries.update",
  ];
  const head = `import { entriesInPeriod, entriesStartingIn } from "@apet97/clockify115-sdk/dates";
import { timeEntryUpdate } from "@apet97/clockify115-sdk/updates";`;
  const read = (body: string, { above = "", running = "running: true" } = {}) => `
  const week = dayWindow("2026-11-02", "2026-11-08", "UTC");
  let result = 0;
  ${above}
  for await (const entry of timeEntriesIn(ctx.clockify, week, { userId, types: ["REGULAR"], ${running} })) {
    ${body}
  }
  return { result };`;
  const milliseconds = `result += Date.parse(entry.timeInterval.end ?? new Date(ctx.now()).toISOString()) - Date.parse(entry.timeInterval.start);`;
  const older = `for (const timer of await listAll(ctx.clockify.timeEntries.listInProgress))
    if (timer.timeInterval.start < week.start) result += ctx.now() - Date.parse(timer.timeInterval.start);`;
  const edits = `await ctx.clockify.timeEntries.update({ timeEntryId: entry.id, body: timeEntryUpdate.body(entry, { billable: true }) });`;
  const about = async (jobs: Record<string, string>, choice?: string) => {
    const { findings, escapes } = await checked(jobs, {
      uses,
      head,
      ...(choice && {
        decisions: { "period.runningTimers": { choice, by: "answered" } },
      }),
    });
    const mine = ({ code }: { code: string }) => code === "E_OLDER_TIMERS";
    return { findings: findings.filter(mine), escapes: escapes.filter(mine) };
  };
  const items = (findings: readonly { item: string }[]) => findings.map(({ item }) => item);

  it("is missed by a read of the period alone", async () => {
    const jobs = {
      hours: read(milliseconds),
      // An overlap needs no clock: a timer has no end yet.
      overlaps: read(
        `if (!entry.timeInterval.end || entry.timeInterval.end > week.start) result += 1;`,
      ),
      number: read("result += entry ? 1 : 0;"),
      later: read(milliseconds, { running: "running: ctx.now() > 0" }),
    };
    for (const choice of ["counted", undefined]) {
      const { findings } = await about(jobs, choice);
      expect(items(findings), choice).toEqual(Object.keys(jobs).map((id) => `jobs.${id}`));
      expect(findings[0]!.message).toContain("jobs.hours reads the running timers of a period at");
      expect(findings[0]!.message).toContain("listAll(ctx.clockify.timeEntries.listInProgress)");
      expect(findings[0]!.message).toContain("// older-timers: <reason>");
    }
  });

  it("is missed by the helpers of the Clockify SDK too, where the spec says that timers count", async () => {
    const through = (call: string) => read(milliseconds).replace(/timeEntriesIn\(.*\}\)/, call);
    const jobs = {
      starting: through("entriesStartingIn(ctx.clockify.timeEntries, userId, week)"),
      period: through(
        "entriesInPeriod(ctx.clockify.timeEntries, { users: [userId], period: week })",
      ),
    };
    const { findings } = await about(jobs, "counted");
    expect(items(findings)).toEqual(["jobs.starting", "jobs.period"]);
    expect(findings[0]!.message).toContain("entriesStartingIn gives only the timers that started");
    expect(findings[1]!.message).toContain("entriesInPeriod gives only the timers that started");
    // These helpers give the timers unasked, so the code alone does not show that it wants them.
    for (const choice of ["skipped", undefined])
      expect((await about(jobs, choice)).findings, choice).toEqual([]);
    const listed = `const week = dayWindow("2026-11-02", "2026-11-08", "UTC");\n  let result = 0;\n  ${older}\n  return { result };`;
    expect((await about({ ...jobs, listed }, "counted")).findings).toEqual([]);
  });

  it("is found where a handler of the add-on lists the timers that run now", async () => {
    expect(
      (
        await about(
          { hours: `${read(milliseconds).replace("return {", `${older}\n  return {`)}` },
          "counted",
        )
      ).findings,
    ).toEqual([]);
    expect(
      (
        await about({
          hours: read(milliseconds),
          other: `const week = dayWindow("2026-11-02", "2026-11-08", "UTC");\n  let result = 0;\n  ${older}\n  return { result };`,
        })
      ).findings,
    ).toEqual([]);
  });

  it("may be left out under a comment with a reason, which is listed", async () => {
    const { findings, escapes } = await about(
      {
        reasoned: read(milliseconds, {
          above: "// older-timers: an entry belongs to the week in which it starts",
        }),
        empty: read(milliseconds, { above: "// older-timers:" }),
      },
      "counted",
    );
    expect(escapes).toEqual([
      expect.objectContaining({
        item: "jobs.reasoned",
        reason: "an entry belongs to the week in which it starts",
      }),
    ]);
    expect(items(findings)).toEqual(["jobs.empty"]);
    expect(findings[0]!.message).toContain("older-timers comment above gives no reason");
  });

  it("does not matter to an add-on that counts none, or that edits the entries of the period", async () => {
    const finished = read(milliseconds, { running: "running: false" });
    expect((await about({ finished })).findings).toEqual([]);
    expect(
      (await about({ hours: read(`if (entry.timeInterval.end) result += 1;`) }, "skipped"))
        .findings,
    ).toEqual([]);
    const { findings } = await about({
      edits: read(edits),
      // This one edits by the length, so the timer from before the period matters.
      long: read(`if (!entry.timeInterval.end) ${edits}`),
    });
    expect(items(findings)).toEqual(["jobs.long"]);
  });
});
