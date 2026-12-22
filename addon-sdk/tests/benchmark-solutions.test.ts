import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { buildSolution } from "../../benchmark/lib/solutions.mjs";
import { checkGeneratedAddon } from "../../create-clockify-addon/src/index.mjs";

const root = resolve(import.meta.dirname, "../..");
const solutions = join(root, "benchmark/solutions");

// git holds only the written files of a solution. Nothing else builds the projects before the next dry run.
it("builds each platform solution of the benchmark from its spec and its written files", async () => {
  const directory = await mkdtemp(join(tmpdir(), "solutions-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const tasks = await readdir(solutions);
  const problems: string[] = [];
  const next = async (): Promise<void> => {
    const task = tasks.pop();
    if (!task) return;
    const project = join(directory, task);
    await buildSolution(task, "platform", project, root)
      .then(() => checkGeneratedAddon({ directory: project, strict: true }))
      .catch((error: Error) => problems.push(`${task}: ${error.message}`));
    return next();
  };
  await Promise.all([next(), next(), next(), next()]);
  expect(problems).toEqual([]);
}, 300_000);
