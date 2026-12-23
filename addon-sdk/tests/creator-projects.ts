import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, onTestFinished } from "vitest";
import { checkAddonScopes, generateFromSpec } from "create-clockify-addon";

export const entryList = "timeEntries.listForUser";
// Each test type-checks a generated project in a child process, which a loaded machine slows several times over.
export const timeoutMs = 300_000;
export const view = "views.week";

/** A new add-on from these spec fields, with these handler files in place of their generated stubs. */
export async function project(fields: object, handlers: Readonly<Record<string, string>> = {}) {
  const directory = await mkdtemp(join(tmpdir(), "creator-projects-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  await generateFromSpec({
    directory,
    spec: {
      specVersion: 2,
      key: "week-hours",
      name: "Week hours",
      runtime: "node",
      store: "sqlite",
      ...fields,
    },
  });
  await symlink(
    resolve(import.meta.dirname, "../../node_modules"),
    join(directory, "node_modules"),
    "junction",
  );
  for (const [id, source] of Object.entries(handlers))
    await writeFile(join(directory, `src/handlers/${id}.ts`), source);
  return directory;
}

/** A new add-on with one view that declares `uses`. Without a handler, the view keeps its generated stub. */
export const addon = (uses: readonly string[], handler?: string) =>
  project({ views: { week: { uses } } }, handler === undefined ? {} : { [view]: handler });

/** The project's own `npm run verify:fast`: the type check, then `create-clockify-addon --check`. */
export const verify = (directory: string) =>
  spawnSync("npm", ["run", "--silent", "verify:fast"], { cwd: directory, encoding: "utf8" });

/** What the static check of the project finds: each code with what it is about. */
export const findings = async (directory: string) =>
  (await checkAddonScopes({ directory })).findings.map(({ code, item }) => [code, item]);

/** The smallest invariants file that a proposal accepts. */
export const oneInvariant = `import { defineInvariants } from "@apet97/clockify-addon-sdk/testing";
export const invariants = defineInvariants({
  runs: 2,
  invariants: [{ name: "the view answers", description: "The view never fails.", check: (world) => world.compared(1, "an answer") }],
  steps: [{ name: "a user opens the page", run: () => undefined }],
});
`;

/** A command in the project, with its output. */
export function run(directory: string, command: string, args: readonly string[]) {
  // Prettier and ESLint colour their output when CI is set, and npm names each script. The assertions read the plain text.
  const { status, stdout, stderr } = spawnSync(command, args, {
    cwd: directory,
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: undefined, npm_config_loglevel: "silent" },
  });
  return { status, output: stdout + stderr };
}

/** One of the project's npm scripts, with its output. */
export const script = (directory: string, name: string) => run(directory, "npm", ["run", name]);

/**
 * `npm run verify` without its last step, which plants bugs for up to 60 s. That step has its own tests in
 * planted.test.ts, the CI jobs verify:examples run it for each example and shape, and workflow-verify.test.ts runs the
 * whole script.
 */
export const verifyWithoutPlanted = (directory: string) => {
  const { scripts } = JSON.parse(readFileSync(join(directory, "package.json"), "utf8")) as {
    scripts: { "verify:steps": string };
  };
  const steps = scripts["verify:steps"].split(" && ");
  expect(steps.pop()).toMatch(/^npm run planted /);
  return run(directory, "sh", ["-c", steps.join(" && ")]);
};

/** A view that reads the entries of a week with this code. */
export const handler = (imports: string, body: string) => `${imports}
import type { ViewHandler } from "../generated/handlers.js";

const handler: ViewHandler<"${view}"> = async (ctx) => {
  const week = dayWindow("2026-01-05", "2026-01-11", "UTC");
  let hours = 0;
${body}
  return json({ hours });
};
export default handler;
`;

export const define = (...names: string[]) =>
  `import { ${["dayWindow", "entryHours", "json", ...names].join(", ")} } from "@apet97/clockify-addon-sdk/define";`;

export const withKitHelper = (options: string) =>
  handler(
    define("timeEntriesIn"),
    `  for await (const entry of timeEntriesIn(ctx.clockify, week${options})) hours += entryHours(entry);`,
  );
