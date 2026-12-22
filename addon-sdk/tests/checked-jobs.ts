import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { checkAddonScopes, generateFromSpec } from "create-clockify-addon";
import { onTestFinished } from "vitest";

const repository = resolve(import.meta.dirname, "../..");
// Each check type-checks a generated project, which a loaded machine slows several times over.
export const timeoutMs = 300_000;

/** The parts of the spec that a test adds, the operations of each job, and the code of `src/lib/shared.ts`. */
interface Addon {
  readonly uses: readonly string[];
  readonly lib?: string;
  /** More lines at the top of each handler, such as imports. */
  readonly head?: string;
  readonly [part: string]: unknown;
}

/** A generated add-on with one job for each entry of `jobs`, whose handler has that code, and what the check says. */
export async function checked(
  jobs: Readonly<Record<string, string>>,
  { uses, lib = "", head = "", ...spec }: Addon,
) {
  const directory = await mkdtemp(join(tmpdir(), "checked-jobs-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  await generateFromSpec({
    directory,
    spec: {
      specVersion: 2,
      key: "checked-jobs",
      name: "Checked jobs",
      description: "Reads the time of a team.",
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
      `import { dayWindow, listAll, stopTimer, timeEntriesIn } from "@apet97/clockify-addon-sdk/define";${head && `\n${head}`}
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
