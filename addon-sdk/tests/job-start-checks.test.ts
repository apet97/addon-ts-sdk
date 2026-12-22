import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { checkAddonScopes, generateFromSpec } from "create-clockify-addon";
import { expect, it, onTestFinished } from "vitest";

const repository = resolve(import.meta.dirname, "../..");

/** The jobs that start another one, in this file. `watch` runs each day, and nothing runs `import` on a schedule. */
const chains = {
  watch: `// The next day's run does what an open run of \`fill\` is past.
  await ctx.jobs.start("fill");`,
  import: 'await ctx.jobs.start("index");',
};

/** What the check says about an add-on whose actions have this code. */
async function checked(actions: Record<string, string>) {
  const directory = await mkdtemp(join(tmpdir(), "job-start-checks-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  await generateFromSpec({
    directory,
    spec: {
      specVersion: 2,
      key: "job-start-checks",
      name: "Job start checks",
      description: "Checks each entry against the rules.",
      runtime: "node",
      store: "sqlite",
      lifecycle: { installed: {} },
      actions: Object.fromEntries(
        Object.keys(actions).map((id) => [id, { calledBy: "The company's own server calls it." }]),
      ),
      jobs: {
        sweep: { every: "hour" },
        fill: { concurrency: "one-per-job" },
        send: {},
        watch: { every: "day" },
        import: {},
        index: { concurrency: "one-per-workspace" },
      },
      projections: { entries: { source: "timeEntries", running: false } },
    } as never,
  });
  await symlink(join(repository, "node_modules"), join(directory, "node_modules"), "junction");
  await mkdir(join(directory, "src/lib"), { recursive: true });
  const write = (file: string, code: string) => writeFile(join(directory, "src", file), code);
  await write(
    "lib/jobs.ts",
    `import type { AddonJobs } from "@apet97/clockify-addon-sdk/define";
export async function sweepNow(jobs: AddonJobs) {
  await jobs.start("sweep", { subjectId: "sweep" });
}
/** The subject names the work, so an open run does this very work. */
export async function sendFor(jobs: AddonJobs, day: string) {
  return jobs.start("send", { subjectId: \`send-\${day}\` });
}
`,
  );
  await write(
    "handlers/lifecycle.installed.ts",
    `import type { LifecycleHandler } from "../generated/handlers.js";
import { projections } from "../generated/projections.js";
const handler: LifecycleHandler<"lifecycle.installed"> = async (ctx) => {
  await ctx.jobs.start("fill");
  await ctx.jobs.start(projections.entries.job);
};
export default handler;
`,
  );
  for (const [id, code] of Object.entries(chains))
    await write(
      `handlers/jobs.${id}.ts`,
      `import type { JobHandler } from "../generated/handlers.js";
const handler: JobHandler<"jobs.${id}"> = async (ctx) => {
  ${code}
};
export default handler;
`,
    );
  for (const [id, code] of Object.entries(actions))
    await write(
      `handlers/actions.${id}.ts`,
      `import { sendFor, sweepNow } from "../lib/jobs.js";
import type { ActionHandler } from "../generated/handlers.js";
import { projections } from "../generated/projections.js";
const handler: ActionHandler<"actions.${id}"> = async (ctx) => {
  await ctx.storage.put("rules", "limit", { hours: 8 });
${code}
  return { message: "Saved. The add-on now checks the entries." };
};
export default handler;
`,
    );
  const { findings, escapes } = await checkAddonScopes({ directory });
  const about = ({ code }: { code: string }) => code === "E_START_UNREAD";
  return { findings: findings.filter(about), escapes: escapes.filter(about) };
}

it("refuses a start whose answer nobody reads when an open run can refuse it", async () => {
  const refused = {
    oneSubject: '  await ctx.jobs.start("sweep", { subjectId: "sweep" });',
    // The job allows one open run, whatever its subject is.
    onePerJob: '  await ctx.jobs.start("fill");',
    voided: '  void ctx.jobs.start("fill", { subjectId: `fill-${ctx.now()}` });',
    caught: '  await ctx.jobs.start("sweep", { subjectId: "sweep" }).catch(() => undefined);',
    inHelper: "  await sweepNow(ctx.jobs);",
    named: '  const subjectId = "sweep";\n  await ctx.jobs.start("sweep", { subjectId });',
  };
  const accepted = {
    read: `  const started = await ctx.jobs.start("sweep", { subjectId: "sweep" });
  if (started.status === "refused") return { message: "Saved. The next hourly run checks the entries." };`,
    answered: '  return ctx.jobs.start("fill");',
    ownSubject: '  await ctx.jobs.start("send", { subjectId: `send-${ctx.now()}` });',
    anySubject: '  await ctx.jobs.start("send");',
    ownWork: '  await sendFor(ctx.jobs, "2026-12-22");',
    projection: "  await ctx.jobs.start(projections.entries.job);",
    reason: `  // start-unread: the rule for new entries needs no second look at the old ones
  await ctx.jobs.start("sweep", { subjectId: "sweep" });`,
  };
  const { findings, escapes } = await checked({ ...refused, ...accepted });
  expect(findings.map(({ item }) => item)).toEqual([
    ...Object.keys(refused).map((id) => `actions.${id}`),
    "jobs.import",
  ]);
  const { message } = findings[0]!;
  expect(message).toContain(
    "actions.oneSubject starts the job sweep at src/handlers/actions.oneSubject.ts:6",
  );
  expect(message).toContain('when its status is "refused"');
  expect(message).toContain("// start-unread: <reason>");
  expect(findings[4]!.message).toContain("src/lib/jobs.ts:3");
  expect(escapes.map(({ item, reason }) => [item, reason])).toEqual([
    ["actions.reason", "the rule for new entries needs no second look at the old ones"],
  ]);
}, 300_000);
