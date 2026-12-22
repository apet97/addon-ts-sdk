import { basename } from "node:path";
import { BaseSequencer, type TestSpecification } from "vitest/node";
import { divide, secondsOf } from "../../scripts/by-time.mjs";

const time = ({ moduleId }: TestSpecification) =>
  secondsOf("tests", basename(moduleId, ".test.ts"));

/**
 * Divides the test files of `--shard` by their time, and starts the slow ones first in CI. Vitest itself divides them by a
 * hash of their path, so one part can get most of the slow files. In CI it knows no earlier run and starts the largest
 * files first, so one that takes minutes can start last. Elsewhere it knows what failed and what took long.
 */
export class ByTime extends BaseSequencer {
  override shard(files: TestSpecification[]) {
    const { index, count } = this.ctx.config.shard!;
    return Promise.resolve(divide(files, count, time, ({ moduleId }) => moduleId)[index - 1]!);
  }

  override async sort(files: TestSpecification[]) {
    const sorted = await super.sort(files);
    return process.env.CI ? sorted.sort((a, b) => time(b) - time(a)) : sorted;
  }
}
