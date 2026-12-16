import { expectTypeOf } from "vitest";
import {
  job,
  STANDARD_JOB_STATES,
  type JobMove,
  type JobCompletion,
  type JobReceipt,
  type JobSubject,
  type ProcessRow,
} from "../../src/jobs";

const preset = job({ id: "read", uses: ["projects.list"], run() {} });
expectTypeOf(preset.uses).items.toEqualTypeOf<"projects.list">();
expectTypeOf(preset.states.oneOpenPerWorkspace).toEqualTypeOf<false>();
const named = job({ id: "read", concurrency: "one-per-job", run() {} });
expectTypeOf(named.states.oneOpenPerWorkspace.job).toBeString();

type Move = JobMove<typeof STANDARD_JOB_STATES>;
const subject = { subjectId: "id", expectedRevision: 1, expectedGeneration: "generation" };
const finish: Move = { ...subject, from: "running", to: "succeeded", expectedOwner: "owner" };
// @ts-expect-error An idle subject must be started through admission.
const start: Move = { ...subject, from: "idle", to: "running" };
// @ts-expect-error An idle subject cannot fail before starting.
const fail: Move = { ...subject, from: "idle", to: "failed" };

declare const current: JobSubject;
// @ts-expect-error The generation is immutable.
current.generation = "replacement";

const recover: ProcessRow = {
  rowKey: "one",
  marker: "one",
  settlementMs: 2_000,
  send: () => ({ status: "possibly-committed", cause: "connection" }),
  readBack(marker, row) {
    expectTypeOf(marker).toBeString();
    expectTypeOf(row.status).toEqualTypeOf<"possibly-committed">();
    expectTypeOf(row.updatedAt).toBeNumber();
    // @ts-expect-error An uncertain row has no confirmed remote ID.
    void row.targetId;
    return { status: "absent", confirmed: true };
  },
};
expectTypeOf<JobCompletion<unknown>["status"]>().toEqualTypeOf<
  Exclude<JobReceipt["status"], "running">
>();
void [finish, start, fail, recover];
