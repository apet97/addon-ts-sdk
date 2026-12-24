import { basename } from "node:path";
import { BaseSequencer, type TestSpecification } from "vitest/node";
import { divide, secondsOf } from "../../scripts/by-time.mjs";

const time = ({ moduleId }: TestSpecification) =>
  secondsOf("tests", basename(moduleId, ".test.ts"));

/**
 * Divides the test files of `--shard` by their time, and starts the slow ones first, behind those that failed in the last
 * run. Vitest itself divides them by a hash of their path, so one part can get most of the slow files. Without an earlier
 * run, as in CI and in a new clone, it starts the largest files first, so one that takes minutes can start last.
 */
export class ByTime extends BaseSequencer {
  override shard(files: TestSpecification[]) {
    const { index, count } = this.ctx.config.shard!;
    return Promise.resolve(divide(files, count, time, ({ moduleId }) => moduleId)[index - 1]!);
  }

  override async sort(files: TestSpecification[]) {
    const failed = (file: TestSpecification) =>
      Number(this.ctx.cache.getTestSpecificationResult(file)?.failed ?? false);
    const sorted = await super.sort(files);
    return sorted.sort((a, b) => failed(b) - failed(a) || time(b) - time(a));
  }
}
