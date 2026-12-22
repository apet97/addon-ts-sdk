import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { format } from "prettier";
import { expect, onTestFinished } from "vitest";
import { generateFromSpec, type AddonSpec } from "create-clockify-addon";

export const base = {
  specVersion: 2,
  key: "entry-copy",
  name: "Entry copy",
  description: "Keeps a copy of the workspace's time entries.",
  runtime: "node",
  store: "sqlite",
};
export const entries = { source: "timeEntries", running: true };
export const declared = { projections: { entries } };

// A test here installs nothing, but it type-checks and runs a generated project in child processes.
export const timeoutMs = 600_000;

/** How many runs the generated test of the projection makes here. In the examples it makes 20 and more. */
const RUNS = 3;

/** A new add-on from these spec fields, with these files in place of what the generator wrote. */
export async function project(fields: object, files: Readonly<Record<string, string>> = {}) {
  const directory = await mkdtemp(join(tmpdir(), "creator-projections-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  await generateFromSpec({ directory, spec: { ...base, ...fields } as AddonSpec });
  await symlink(
    resolve(import.meta.dirname, "../../node_modules"),
    join(directory, "node_modules"),
    "junction",
  );
  for (const [name, source] of Object.entries(files))
    await writeFile(join(directory, name), await format(source, { filepath: name }));
  const rules = join(directory, "tests/projections.test.ts");
  const written = await readFile(rules, "utf8").catch(() => undefined);
  if (written) {
    const shorter = written.replace(
      /^( *)(faults: .*,)\n(?: *\/\/ .*\n *runs: 5,\n)?/m,
      `$1$2\n$1runs: ${RUNS},\n`,
    );
    expect(shorter).toContain(`runs: ${RUNS},`);
    await writeFile(rules, shorter);
  }
  return directory;
}
