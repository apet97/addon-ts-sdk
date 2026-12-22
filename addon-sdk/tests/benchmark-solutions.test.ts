import { readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import { checkGeneratedAddon } from "../../create-clockify-addon/src/index.mjs";

const solutions = resolve(import.meta.dirname, "../../benchmark/solutions");

// The examples run this check in their own verify. Nothing runs the verify of a solution before the next benchmark.
it("keeps the platform solutions of the benchmark as the generator writes them today", async () => {
  const drifted: string[] = [];
  for (const task of await readdir(solutions))
    await checkGeneratedAddon({ directory: resolve(solutions, task, "platform") }).catch(
      (error: Error) => drifted.push(`${task}: ${error.message}`),
    );
  expect(drifted, "Run npm run regenerate in each of these projects.").toEqual([]);
}, 120_000);
