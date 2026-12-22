import { basename } from "node:path";
import { BaseSequencer, type TestSpecification } from "vitest/node";
import { divide } from "../../scripts/by-time.mjs";

/**
 * How many seconds a slow test file took in a creator job: the mean of Node 24 and the oldest Node. Each job prints the
 * time of its files. A file without an entry counts as `usual`, so a new test file needs none. A wrong number only
 * makes the parts uneven.
 */
export const seconds: Readonly<Record<string, number>> = {
  "creator-helpers": 406,
  "spec-diff": 391,
  "creator-projections": 358,
  "planted-audit": 316,
  "workflow-verify": 257,
  shapes: 253,
  decisions: 234,
  workflow: 205,
  "project-scripts": 182,
  "planted-stored": 139,
  "creator-outside": 113,
  recipes: 106,
  "creator-tooling": 103,
  "proposal-findings": 85,
  "proposal-invariants": 76,
  creator: 75,
  "hollow.built": 66,
  "readiness-fixtures.built": 60,
  "readiness.built": 54,
  impact: 52,
  "readiness-messages.built": 47,
  scopes: 45,
  "studio.built": 36,
  planted: 34,
  host: 31,
  "hollow-jobs.built": 31,
  "delivery-check": 31,
  twin: 30,
  "readiness-secrets.built": 30,
  "time-checks": 29,
  "webhook-records": 28,
  "hollow-evidence.built": 28,
  "decision-readings": 20,
  "agent-docs": 19,
  "webhook-events": 18,
  "updates.built": 18,
  "partial-updates": 16,
  "decision-proofs": 16,
  "readiness-forms.built": 15,
  "late-deletions": 14,
  "member-access.built": 12,
  "timer-checks": 11,
  "first-pages": 11,
  "generated-databases": 11,
  "page-redraw": 11,
  "page-answers": 11,
  "worker-globals": 11,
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
