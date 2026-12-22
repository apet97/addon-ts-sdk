import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { onTestFinished } from "vitest";
import { checkAddonScopes, generateFromSpec } from "create-clockify-addon";

const modules = resolve(import.meta.dirname, "../../node_modules");

/** The file that `jobFindings` writes. */
export const jobFile = "src/handlers/jobs.sync.ts";

/** A generated add-on with the job `sync`, which may call `uses`. `more` holds other parts of its spec. */
export async function jobAddon(uses: readonly string[], more: object = {}) {
  const directory = await mkdtemp(join(tmpdir(), "job-findings-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const spec = {
    specVersion: 2,
    key: "job-findings",
    name: "Job findings",
    description: "Works on records in a job.",
    runtime: "node",
    store: "sqlite",
    minimalSubscriptionPlan: "PRO",
    jobs: { sync: { every: "day", uses } },
    ...more,
  };
  await generateFromSpec({ directory, spec: spec as never });
  await symlink(modules, join(directory, "node_modules"), "junction");
  return directory;
}

/**
 * The function that comes back writes the job of `jobAddon`, with `body` in its handler and `lib` beside it, and gives
 * what `--check` finds with `code`, and what it accepts.
 */
export async function jobFindings(code: string, uses: readonly string[], imports = "", start = "") {
  const directory = await jobAddon(uses);
  return async (body: string, lib = "") => {
    await writeFile(
      join(directory, jobFile),
      `${imports}
import type { JobHandler } from "../generated/handlers.js";
type Clockify = Parameters<JobHandler<"jobs.sync">>[0]["clockify"];
${lib}
const handler: JobHandler<"jobs.sync"> = async (ctx) => {
${start}
${body}
};
export default handler;
`,
    );
    const { findings, escapes } = await checkAddonScopes({ directory });
    const own = <T extends { code: string }>(items: readonly T[]) =>
      items.filter((item) => item.code === code);
    return { findings: own(findings), escapes: own(escapes) };
  };
}
