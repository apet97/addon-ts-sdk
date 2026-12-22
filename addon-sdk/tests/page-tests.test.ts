import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { generateFromSpec } from "create-clockify-addon";

/** A new project with these parts, linked to the packages of this repository. */
async function generated(parts: object) {
  const directory = await mkdtemp(join(tmpdir(), "page-tests-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  await generateFromSpec({
    directory,
    spec: {
      specVersion: 2,
      key: "page-tests",
      name: "Page tests",
      runtime: "node",
      store: "sqlite",
      ...parts,
    } as never,
  });
  await symlink(
    resolve(import.meta.dirname, "../../node_modules"),
    join(directory, "node_modules"),
    "junction",
  );
  return (name: string) => join(directory, name);
}

it("gives a project with only pages a test for each page, which passes", async () => {
  const at = await generated({
    components: { board: { type: "sidebar" }, rates: { type: "widget", accessLevel: "ADMINS" } },
  });
  const tests = await readFile(at("tests/routes.test.ts"), "utf8");
  expect(tests.match(/^test\(/gm)).toHaveLength(2);
  // Only the page for admins refuses a member.
  expect(tests.match(/403/g)).toHaveLength(1);
  const run = spawnSync(
    process.execPath,
    ["--import", "tsx", "--test", "--test-reporter=tap", "tests/routes.test.ts"],
    { cwd: at("."), encoding: "utf8" },
  );
  expect(run.status, run.stdout + run.stderr).toBe(0);
  expect(run.stdout).toMatch(/^# pass 2$/m);
  for (const tool of [
    ["typescript/bin/tsc", "--noEmit"],
    ["eslint/bin/eslint.js", "tests"],
  ]) {
    const [bin, ...args] = tool as [string, string];
    const checked = spawnSync(process.execPath, [at(`node_modules/${bin}`), ...args], {
      cwd: at("."),
      encoding: "utf8",
    });
    expect(checked.status, checked.stdout + checked.stderr).toBe(0);
  }
}, 300_000);

it("gives a project with only a job the test helper, and one with only a lifecycle hook none", async () => {
  const job = await generated({ jobs: { count: { every: "hour" } } });
  expect(existsSync(job("tests/twin.ts"))).toBe(true);
  expect(existsSync(job("tests/routes.test.ts"))).toBe(false);
  const hook = await generated({ lifecycle: { installed: {} } });
  expect(existsSync(hook("tests/twin.ts"))).toBe(false);
}, 300_000);
