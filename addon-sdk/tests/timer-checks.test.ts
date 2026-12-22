import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { checkAddonScopes, generateFromSpec } from "create-clockify-addon";
import { describe, expect, it, onTestFinished } from "vitest";

const repository = resolve(import.meta.dirname, "../..");
const timeoutMs = 300_000;

/** A generated add-on with one job for each entry of `jobs`, whose handler has that code, and what the check says. */
async function checked(
  jobs: Record<string, string>,
  { uses, lib = "", ...spec }: { uses: string[]; lib?: string; [part: string]: unknown },
) {
  const directory = await mkdtemp(join(tmpdir(), "timer-checks-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  await generateFromSpec({
    directory,
    spec: {
      specVersion: 2,
      key: "timer-checks",
      name: "Timer checks",
      description: "Stops and counts running timers.",
      runtime: "node",
      store: "sqlite",
      jobs: Object.fromEntries(Object.keys(jobs).map((id) => [id, { every: "hour", uses }])),
      ...spec,
    } as never,
  });
  await symlink(join(repository, "node_modules"), join(directory, "node_modules"), "junction");
  await mkdir(join(directory, "src/lib"), { recursive: true });
  await writeFile(join(directory, "src/lib/shared.ts"), `${lib}\nexport {};\n`);
  for (const [id, code] of Object.entries(jobs))
    await writeFile(
      join(directory, `src/handlers/jobs.${id}.ts`),
      `import { dayWindow, listAll, stopTimer, timeEntriesIn } from "@apet97/clockify-addon-sdk/define";
import * as shared from "../lib/shared.js";
import type { JobHandler } from "../generated/handlers.js";
const userId = "5eed00000000000000000002";
const timer = { id: "5eed00000000000000000001", userId, timeInterval: { start: "2026-11-02T08:00:00Z" } };
const handler: JobHandler<"jobs.${id}"> = async (ctx) => {
${code}
};
export default handler;
`,
    );
  const { findings, escapes } = await checkAddonScopes({ directory });
  // The tests are about one call. Which other operations the job lists does not matter to them.
  const about = ({ code }: { code: string }) =>
    !["E_OPERATION_UNUSED", "E_SCOPE_UNUSED"].includes(code);
  return { findings: findings.filter(about), escapes };
}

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
    detailedFilter: { page: 1, pageSize: 200 },
  });`;
  const jobs = {
    finished: total(finished),
    off: total('{ userId, types: ["REGULAR"], running: false }'),
    named: total("options", `const options = ${finished} as const;`),
    // These read the timers too, or the code decides it later.
    running: total('{ userId, types: ["REGULAR"], running: true }'),
    beside: total(finished, listed),
    direct: "return { entries: await ctx.clockify.timeEntries.listForUser({ userId }) };",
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

  it("may read them for another decision", async () => {
    // A page can list the timers and count each one as zero seconds.
    expect((await found(jobs, {}, "skipped")).items).toEqual([]);
  });
});
