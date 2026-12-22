import { basename } from "node:path";
import { BaseSequencer, type TestSpecification } from "vitest/node";
import { divide } from "../../scripts/by-time.mjs";

/**
 * How many seconds a slow test file took in a creator job on Node 24. Each job prints the time of its files. A file
 * without an entry counts as `usual`, so a new test file needs none. A wrong number only makes the parts uneven.
 */
export const seconds: Readonly<Record<string, number>> = {
  planted: 270,
  "creator-helpers": 173,
  decisions: 117,
  workflow: 114,
  "spec-diff": 105,
  shapes: 103,
  "creator-outside": 93,
  "creator-tooling": 73,
  "project-scripts": 70,
  creator: 65,
  "proposal-findings": 48,
  "readiness.built": 45,
  "readiness-fixtures.built": 45,
  recipes: 33,
  impact: 30,
  "studio.built": 30,
  twin: 30,
  host: 25,
  "time-checks": 21,
  "webhook-records": 20,
  scopes: 16,
  "agent-docs": 14,
  "webhook-events": 13,
  "page-answers": 12,
};
const usual = 8;

const time = ({ moduleId }: TestSpecification) => seconds[basename(moduleId, ".test.ts")] ?? usual;

/**
 * Divides the test files of `--shard` by their time and starts the slow ones first. Vitest itself divides them by a
 * hash of their path, so one part can get most of the slow files. The times are in the repository and not in a cache:
 * each job divides the files for itself, and two jobs with other times could both leave a file out.
 */
export class ByTime extends BaseSequencer {
  override shard(files: TestSpecification[]) {
    const { index, count } = this.ctx.config.shard!;
    return Promise.resolve(divide(files, count, time, ({ moduleId }) => moduleId)[index - 1]!);
  }

  override async sort(files: TestSpecification[]) {
    const sorted = await super.sort(files);
    return this.ctx.config.shard ? sorted.sort((a, b) => time(b) - time(a)) : sorted;
  }
}
