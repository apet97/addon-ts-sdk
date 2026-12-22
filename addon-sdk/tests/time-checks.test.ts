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
async function checked(directory: string, body: string, lib = "") {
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
  const { findings } = await checkAddonScopes({ directory });
  return findings.filter(({ code }) => code !== "E_OPERATION_UNUSED" && code !== "E_SCOPE_UNUSED");
}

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
    for (const [wrong, factor] of [
      ["if (length > maxHours * 3_600_000) return;", "maxHours"],
      ["if (length / 1000 > 3600 * maxHours) return;", "maxHours"],
      ["const longest = (maxHours * HOUR);\n  if (length > longest) return;", "maxHours"],
      ["if (length > over(maxHours)) return;", "hours"],
    ] as const) {
      const [finding, ...more] = await checked(
        directory,
        wrong,
        wrong.includes("over(") ? "const over = (hours: number) => hours * HOUR;" : "",
      );
      expect(more, wrong).toEqual([]);
      expect(finding, wrong).toMatchObject({ code: "E_HOURS_FRACTION", item: "jobs.cap" });
      expect(finding!.message).toContain(`Use hoursToMilliseconds(${factor})`);
      expect(finding!.message).toContain("src/handlers/jobs.cap.ts:");
    }
    for (const right of [
      "if (length > hoursToMilliseconds(maxHours)) return;",
      "if (length > Math.round(maxHours * HOUR)) return;",
      "if (length > 24 * HOUR) return;",
      "if (length / 3_600_000 > maxHours) return;",
      // An hour of the clock on a day is another question.
      'const at = Date.parse("2026-01-12T00:00:00Z") + maxHours * HOUR;\n  void at;',
    ])
      expect(await checked(directory, right), right).toEqual([]);
  });

  it("still follows a resource into a function of the project after it looked into a write", async () => {
    const directory = await addon();
    const lib = `type Entries = (typeof handler extends (ctx: infer C) => unknown ? C : never) extends {
  clockify: { timeEntries: infer T };
} ? T : never;
const newest = (entries: Pick<Entries, "listForUser">, userId: string) => entries.listForUser({ userId });`;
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
    for (const [name, wrong] of [
      ["writeOnce", `${body}\n  await writeOnce(() => ${update});`],
      ["writeOnce", `${body}\n  await writeOnce(() => ${update}, { beforeResend: ctx.fence });`],
      ["resendRefusedWrite", `${body}\n  await resendRefusedWrite(() => ${update});`],
      ["runWrite", `${body}\n  const send = () => ${update};\n  await runWrite(send);`],
      // The body from before the call, by its full name.
      [
        "writeOnce",
        `${body}\n  await writeOnce(() => ${update.replace("body }", "body: body }")});`,
      ],
    ] as const) {
      const findings = await checked(directory, wrong);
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
    // Without a resend helper nothing is sent again.
    for (const right of [fresh, reads, `${body}\n  await ${update};`])
      expect(await checked(directory, right), right).toEqual([]);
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
        `await stopTimer(ctx.clockify, { id: timeEntryId, userId, timeInterval: { start: ${end} } }, { end: ctx.now() });`,
      ),
    ).toEqual([]);
  });

  it("shows stopTimer in the handler stub, and the entry list keeps its own helper", async () => {
    const stub = await readFile(join(await addon(), "src/handlers/jobs.cap.ts"), "utf8");
    expect(stub).toContain("await stopTimer(ctx.clockify, entry, { end: ctx.now() })");
    expect(stub).not.toContain("ctx.clockify.timeEntries.updateForUser({");
    expect(stub).toContain("Clockify stops whichever timer runs when it arrives");
    expect(stub.split("stopTimer(ctx.clockify")).toHaveLength(2);
    expect(stub).toContain('types: ["REGULAR"]');
  });
});

describe("an operation that names no record", () => {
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
  invariants: [{ name: "no timer runs for a day", check: () => undefined }],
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
