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
  { uses, lib = "", decisions }: { uses: string[]; lib?: string; decisions?: object },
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
      ...(decisions && { decisions }),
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
void [dayWindow, listAll, stopTimer, timeEntriesIn, shared];
const userId = "5eed00000000000000000002";
const timer = { id: "5eed00000000000000000001", userId, timeInterval: { start: "2026-11-02T08:00:00Z" } };
void timer;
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
    expect(message).toContain("jobs.dropped stops a timer at src/handlers/jobs.dropped.ts:9");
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
