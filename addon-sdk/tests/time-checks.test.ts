import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  checkAddonScopes,
  generateFromSpec,
  proposeAddon,
  startAddonRequest,
} from "create-clockify-addon";
import { helperExamples } from "../../create-clockify-addon/src/compile.mjs";
import { unnamedOperations } from "../../create-clockify-addon/src/unnamed-records.mjs";

const repository = resolve(import.meta.dirname, "../..");
const timeoutMs = 300_000;
const uses = [
  "timeEntries.get",
  "timeEntries.listForUser",
  "timeEntries.update",
  "timeEntries.updateForUser",
];
const spec = {
  specVersion: 2,
  key: "time-checks",
  name: "Time checks",
  description: "Shortens long entries.",
  runtime: "node",
  store: "sqlite",
  // The job changes the time of other people.
  minimalSubscriptionPlan: "BASIC",
  settings: {
    kind: "managed",
    tabs: [
      {
        id: "general",
        name: "General",
        settings: [{ id: "maxHours", name: "Longest entry", type: "NUMBER", value: 8 }],
      },
    ],
  },
  jobs: { cap: { every: "day", uses } },
};

/** One generated add-on whose job is written with `body`, and the findings that are not about unused operations. */
async function report(directory: string, body: string, lib = "") {
  const source = `import { entryMilliseconds, hoursToMilliseconds, stopTimer, writeOnce } from "@apet97/clockify-addon-sdk/define";
import { timeEntryUpdate } from "@apet97/clockify115-sdk/updates";
import { resendRefusedWrite, runWrite } from "@apet97/clockify115-sdk/write-outcome";
import type { JobHandler } from "../generated/handlers.js";
const HOUR = 60 * 60 * 1000;
void [entryMilliseconds, hoursToMilliseconds, stopTimer, writeOnce, timeEntryUpdate, resendRefusedWrite, runWrite, HOUR];
${lib}
const handler: JobHandler<"jobs.cap"> = async (ctx) => {
  const timeEntryId = "5eed00000000000000000001";
  const userId = "5eed00000000000000000002";
  const entry = await ctx.clockify.timeEntries.get({ timeEntryId });
  const { maxHours } = ctx.settings;
  const length = entryMilliseconds(entry);
  void [userId, length, maxHours];
${body}
};
export default handler;
`;
  await writeFile(join(directory, "src/handlers/jobs.cap.ts"), source);
  const { findings, escapes } = await checkAddonScopes({ directory });
  return {
    findings: findings.filter(
      ({ code }) => code !== "E_OPERATION_UNUSED" && code !== "E_SCOPE_UNUSED",
    ),
    escapes,
  };
}
const checked = async (...written: Parameters<typeof report>) =>
  (await report(...written)).findings;

async function addon() {
  const directory = await mkdtemp(join(tmpdir(), "time-checks-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  await generateFromSpec({ directory, spec: spec as never });
  await symlink(join(repository, "node_modules"), join(directory, "node_modules"), "junction");
  return directory;
}

const update = "ctx.clockify.timeEntries.update({ timeEntryId, body })";
const body = 'const body = timeEntryUpdate.body(entry, { description: "x" });';

describe("the checks of code that works with time", { timeout: timeoutMs }, () => {
  it("rejects a limit in hours that is multiplied without rounding", async () => {
    const directory = await addon();
    const constants = `const CAST = 3_600_000 as const;
const CHECKED = (60 * 60 * 1000) satisfies number;
const UNIT = { hour: 3_600_000 } as const;
void [CAST, CHECKED, UNIT];`;
    for (const [wrong, factor] of [
      ["if (length > maxHours * 3_600_000) return;", "maxHours"],
      ["if (length > maxHours * 60 * 60 * 1000) return;", "maxHours"],
      ["if (length > 60 * maxHours * 60 * 1_000) return;", "maxHours"],
      ["if (length > maxHours * 60 * 60_000) return;", "maxHours"],
      ["if (length > maxHours * 2 * HOUR) return;", "maxHours * 2"],
      // A length of time next to a plus or a minus is no moment.
      ["if (length - maxHours * HOUR > 0) return;", "maxHours"],
      ["if (length > maxHours * HOUR + 1000) return;", "maxHours"],
      [
        'const passed = ctx.now() - Date.parse("2026-01-12T00:00:00Z");\n  if (passed - maxHours * HOUR > 0) return;',
        "maxHours",
      ],
      ["let limit = maxHours;\n  limit *= HOUR;\n  if (length > limit) return;", "limit"],
      ["if (length > Math.floor(maxHours * HOUR)) return;", "maxHours"],
      ["const longest = (maxHours * HOUR);\n  if (length > longest) return;", "maxHours"],
      ["if (length > over(maxHours)) return;", "hours"],
      // The type of a constant shows its value, also through a cast and in an object.
      ["if (length > maxHours * CAST) return;", "maxHours"],
      ["if (length > (maxHours as number) * (CHECKED satisfies number)) return;", "maxHours"],
      ["if (length > maxHours * UNIT.hour) return;", "maxHours"],
    ] as const) {
      const [finding, ...more] = await checked(
        directory,
        wrong,
        wrong.includes("over(") ? "const over = (hours: number) => hours * HOUR;" : constants,
      );
      expect(more, wrong).toEqual([]);
      expect(finding, wrong).toMatchObject({ code: "E_HOURS_FRACTION", item: "jobs.cap" });
      expect(finding!.message).toContain(`Use hoursToMilliseconds(${factor})`);
      expect(finding!.message).toContain("src/handlers/jobs.cap.ts:");
    }
    // The advice for seconds stays in seconds.
    for (const wrong of [
      "if (length / 1000 > 3600 * maxHours) return;",
      "if (length / 1000 > maxHours * 60 * 60) return;",
    ]) {
      const [finding, ...more] = await checked(directory, wrong);
      expect(more, wrong).toEqual([]);
      expect(finding, wrong).toMatchObject({ code: "E_HOURS_FRACTION" });
      expect(finding!.message).toContain("For whole seconds write Math.round(maxHours * 3600)");
    }
    for (const right of [
      "if (length > hoursToMilliseconds(maxHours)) return;",
      "if (length > Math.round(maxHours * HOUR)) return;",
      "if (length > 24 * HOUR) return;",
      "if (length / 3_600_000 > maxHours) return;",
      // An hour of the clock on a day is another question.
      'const at = Date.parse("2026-01-12T00:00:00Z") + maxHours * HOUR;\n  void at;',
      "const now = ctx.now();\n  if (Date.parse(entry.timeInterval.start) < now - maxHours * 60 * 60 * 1000) return;",
      "const today = new Date(ctx.now());\n  void (today.getTime() - maxHours * HOUR);",
      // Whole numbers: a rounded value, a count, a loop and a number of days.
      "const whole = Math.round(maxHours);\n  if (length > whole * HOUR) return;",
      'void (Number.parseInt("8", 10) * HOUR);',
      "void ([length].length * HOUR);",
      "void (([length].length + 1) * HOUR);",
      "for (let i = 0; i < 24; i++) void new Date(i * HOUR);",
      "for (let i = -3; i < 3; i++) void (i * HOUR);",
      "const days = [length].length;\n  if (length > days * 24 * HOUR) return;",
      "if (length > 1.5 * HOUR) return;",
      // Rounded in the next step.
      "const ms = maxHours * HOUR;\n  if (length > Math.round(ms)) return;",
      "if (length > Math.round((maxHours * HOUR) as number)) return;",
      "if (length / 60_000 > Math.round((maxHours * HOUR) / 60_000)) return;",
    ])
      expect(await checked(directory, right), right).toEqual([]);
    // A loop in steps of a half hour, and a rounded value that is also used without rounding.
    for (const wrong of [
      "for (let i = 0; i < 24; i += 0.5) void new Date(i * HOUR);",
      "const ms = maxHours * HOUR;\n  if (length > Math.round(ms) || length > ms) return;",
    ])
      expect(
        (await checked(directory, wrong)).map(({ code }) => code),
        wrong,
      ).toEqual(["E_HOURS_FRACTION"]);
  });

  it("accepts a product that is no limit in hours under a comment with a reason, and lists it", async () => {
    const directory = await addon();
    const rate = (comment: string) =>
      `const perSecond = maxHours / 7;\n  ${comment}\n  const perHour = perSecond * 3600;\n  void perHour;`;
    const accepted = await report(directory, rate("// hours-fraction: a rate per second"));
    expect(accepted.findings).toEqual([]);
    expect(accepted.escapes).toEqual([
      expect.objectContaining({
        code: "E_HOURS_FRACTION",
        item: "jobs.cap",
        reason: "a rate per second",
      }),
    ]);
    const [finding] = await checked(directory, rate("// hours-fraction:"));
    expect(finding!.message).toContain("hours-fraction comment above gives no reason");
  });

  it("still follows a resource into a function of the project after it looked into a write", async () => {
    const directory = await addon();
    const lib = `type Entries = (typeof handler extends (ctx: infer C) => unknown ? C : never) extends {
  clockify: { timeEntries: infer T };
} ? T : never;
const newest = (entries: Pick<Entries, "listForUser">, userId: string) => entries.listForUser({ userId, "page-size": 1 });`;
    // The check looks into this write, because it is not told what reads the record.
    const source = `await newest(ctx.clockify.timeEntries, userId);
  await writeOnce(async () => {
    const current = await ctx.clockify.timeEntries.get({ timeEntryId });
    return ctx.clockify.timeEntries.update({ timeEntryId, body: timeEntryUpdate.body(current, {}) });
  });`;
    expect(await checked(directory, source, lib)).toEqual([]);
    const { findings } = await checkAddonScopes({ directory });
    expect(findings.map(({ code, operation }) => `${code} ${operation}`)).not.toContain(
      "E_OPERATION_UNUSED timeEntries.listForUser",
    );
  });

  it("rejects an update that waits after a 429 and is sent again with the old body", async () => {
    const directory = await addon();
    const read = "{ read: () => ctx.clockify.timeEntries.get({ timeEntryId }) }";
    for (const [name, wrong, lib] of [
      ["writeOnce", `${body}\n  await writeOnce(() => ${update});`],
      ["writeOnce", `${body}\n  await writeOnce(() => ${update}, { beforeResend: ctx.fence });`],
      ["resendRefusedWrite", `${body}\n  await resendRefusedWrite(() => ${update});`],
      ["runWrite", `${body}\n  const send = () => ${update};\n  await runWrite(send);`],
      // The body from before the call, by its full name.
      [
        "writeOnce",
        `${body}\n  await writeOnce(() => ${update.replace("body }", "body: body }")});`,
      ],
      // A read whose record the write does not use, or uses only for the ID.
      ["writeOnce", `${body}\n  await writeOnce(() => ${update}, ${read});`],
      ["writeOnce", `${body}\n  await writeOnce((current) => ${update}, ${read});`],
      [
        "writeOnce",
        `${body}\n  await writeOnce((current) => ctx.clockify.timeEntries.update({ timeEntryId: current.id, body }), ${read});`,
      ],
      // A read of other records in the write function.
      [
        "writeOnce",
        `${body}\n  await writeOnce(async () => { await ctx.clockify.timeEntries.listForUser({ userId, "page-size": 1 }); return ${update}; });`,
      ],
      // The write reaches the helper through a function of the project.
      [
        "writeOnce",
        `${body}\n  await safely(() => ${update});`,
        "const safely = (write: () => Promise<unknown>) => writeOnce(write);",
      ],
    ] as const) {
      const findings = await checked(directory, wrong, lib);
      expect(findings, wrong).toEqual([
        expect.objectContaining({
          code: "E_STALE_RESEND",
          item: "jobs.cap",
          operation: "timeEntries.update",
        }),
      ]);
      expect(findings[0]!.message).toContain(`through ${name} at src/handlers/jobs.cap.ts:`);
      expect(findings[0]!.message).toContain("Use writeOnce((current) => …, { read })");
    }
    const fresh = `await writeOnce(
    (current) => ctx.clockify.timeEntries.update({ timeEntryId, body: timeEntryUpdate.body(current, { description: "x" }) }),
    { read: () => ctx.clockify.timeEntries.get({ timeEntryId }) },
  );`;
    // A write function that reads the record itself does so before each send.
    const reads = `const send = async () => {
    const current = await ctx.clockify.timeEntries.get({ timeEntryId });
    const body = timeEntryUpdate.body(current, { description: "x" });
    return ${update};
  };
  await writeOnce(send);`;
    const inside = `await writeOnce(async () => {
    const current = await ctx.clockify.timeEntries.get({ timeEntryId });
    return ctx.clockify.timeEntries.update({ timeEntryId, body: timeEntryUpdate.body(current, { description: "x" }) });
  });`;
    const named = `const send = (current: typeof entry) => ctx.clockify.timeEntries.update({ timeEntryId, body: timeEntryUpdate.body(current, { description: "x" }) });
  await safely(send);
  await safely(send);`;
    // Without a resend helper nothing is sent again.
    for (const [right, lib] of [
      [fresh],
      [inside],
      [reads],
      [`${body}\n  await ${update};`],
      [
        named,
        "const safely = <R>(write: (current: R) => Promise<unknown>) => writeOnce(write, { read: async () => undefined as R });",
      ],
    ] as const)
      expect(await checked(directory, right, lib), right).toEqual([]);
    // A write that the code does not show could be such an update.
    const [hidden, ...more] = await checked(
      directory,
      "const writes = new Map<string, () => Promise<unknown>>();\n  await writeOnce(writes.get(userId)!);",
    );
    expect(more).toEqual([]);
    expect(hidden).toMatchObject({ code: "E_STALE_RESEND" });
    expect(hidden!.message).toContain("a write at src/handlers/jobs.cap.ts:");
    expect(hidden!.message).toContain("the check cannot follow");
    const [made] = await checked(
      directory,
      `await writeOnce(sender(ctx.clockify, timeEntryId), ${read});`,
      `const sender = (clockify: Parameters<typeof handler>[0]["clockify"], timeEntryId: string) => (current: never) =>
  clockify.timeEntries.update({ timeEntryId, body: timeEntryUpdate.body(current, { description: "x" }) });`,
    );
    expect(made!.message).toContain("the check cannot follow");
  });

  it("rejects a direct stop of whichever timer runs, and accepts stopTimer", async () => {
    const directory = await addon();
    const end = "new Date(ctx.now()).toISOString()";
    const direct = await checked(
      directory,
      `await ctx.clockify.timeEntries.updateForUser({ userId, end: ${end} });`,
    );
    expect(direct).toEqual([
      expect.objectContaining({ code: "E_RECORD_UNNAMED", operation: "timeEntries.updateForUser" }),
    ]);
    expect(direct[0]!.message).toContain("Clockify stops whichever timer runs when it arrives");
    expect(direct[0]!.message).toContain("Use stopTimer(ctx.clockify, entry, { end })");
    expect(
      await checked(
        directory,
        `const stopped = await stopTimer(ctx.clockify, { id: timeEntryId, userId, timeInterval: { start: ${end} } }, { end: ctx.now() });
  if (stopped.status === "other-stopped") return { tell: stopped.entry };`,
      ),
    ).toEqual([]);
  });

  it("shows stopTimer in the handler stub, and the entry list keeps its own helper", async () => {
    const stub = await readFile(join(await addon(), "src/handlers/jobs.cap.ts"), "utf8");
    expect(stub).toContain(helperExamples.stopTimer[0]);
    expect(stub).not.toContain("ctx.clockify.timeEntries.updateForUser({");
    expect(stub).toContain("Clockify stops whichever timer runs when it arrives");
    expect(stub.split("stopTimer(ctx.clockify")).toHaveLength(2);
    expect(stub).toContain('types: ["REGULAR"]');
    expect(stub).toContain("It leaves out a timer that still runs");
  });
});

it("shows a stop that keeps the first 12 hours of a forgotten timer and leaves a shorter one alone", async () => {
  const AsyncFunction = (async () => {}).constructor as new (
    ...parts: string[]
  ) => (...values: unknown[]) => Promise<void>;
  const shown = new AsyncFunction(
    "ctx",
    "entry",
    "stopTimer",
    helperExamples.stopTimer[0]!.replace("…", ""),
  );
  const now = Date.parse("2026-12-22T07:00:00Z");
  const ends: unknown[] = [];
  for (const hours of [1, 12, 20])
    await shown(
      { now: () => now },
      { timeInterval: { start: new Date(now - hours * 3_600_000).toISOString() } },
      (_: unknown, entry: { timeInterval: { start: string } }, { end }: { end: number }) =>
        ends.push([hours, (end - Date.parse(entry.timeInterval.start)) / 3_600_000]),
    );
  expect(ends).toEqual([
    [12, 12],
    [20, 12],
  ]);
});

describe("an operation that names no record", { timeout: timeoutMs }, () => {
  it("is found from the paths and request fields of the catalog: only the stop of a timer", () => {
    expect([...unnamedOperations(repository)]).toEqual(["timeEntries.updateForUser"]);
    // The other changes at a list carry the IDs of their records.
    const { ADDON_SCOPE_OPERATIONS: rows } = createRequire(import.meta.url)(
      "@apet97/clockify115-sdk/addon-scopes",
    ) as { ADDON_SCOPE_OPERATIONS: { operation: string; path: string }[] };
    const { path } = rows.find(({ operation }) => operation === "timeEntries.updateForUser")!;
    expect(rows.filter((row) => row.path === path).map(({ operation }) => operation)).toEqual(
      expect.arrayContaining(["timeEntries.startTimer", "timeEntries.deleteMany"]),
    );
  });

  it("is a risk in the proposal and not a safe repeat", async () => {
    const directory = await mkdtemp(join(tmpdir(), "time-checks-proposal-"));
    onTestFinished(() => rm(directory, { recursive: true, force: true }));
    await startAddonRequest({ directory, request: "Stop each timer that runs for 12 hours." });
    await writeFile(join(directory, "addon.spec.json"), JSON.stringify(spec));
    await writeFile(
      join(directory, "workflow/invariants.ts"),
      `import { defineInvariants } from "@apet97/clockify-addon-sdk/testing";
export const invariants = defineInvariants({
  invariants: [{ name: "no timer runs for a day", check: (world) => world.compared(1, "a record") }],
  steps: [{ name: "the schedule runs", run: () => undefined }],
});
`,
    );
    const { effects, decisions } = await proposeAddon({ directory });
    const proposal = await readFile(join(directory, "workflow/PROPOSAL.md"), "utf8");
    const row = proposal
      .split("\n")
      .find((line) => line.includes("PATCH") && line.includes("timeEntries.updateForUser"))!;
    expect(row).toContain("names no record: a repeat can change another one");
    expect(row).not.toContain("safe");
    const risks = proposal.split("## Risks to review")[1]!;
    expect(risks).toContain(
      "Clockify changes whichever record is current when the request arrives",
    );
    expect(risks).toContain("`jobs.cap` must read the record directly before the write");
    expect(effects.filter(({ unnamed }) => unnamed).map(({ operation }) => operation)).toEqual([
      "timeEntries.updateForUser",
    ]);
    // The proposal asks which entries count, since the request does not say.
    expect(decisions.find(({ id }) => id === "period.entryTypes")).toMatchObject({ open: true });
    expect(proposal).toContain("Do breaks, holidays and time off count?");
  });
});
