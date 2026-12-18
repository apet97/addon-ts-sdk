import { expectTypeOf } from "vitest";
import {
  defineAddon,
  job as addonJob,
  type JobOptionsOverride,
  type RuntimeEnv,
} from "../../src/define";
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
expectTypeOf(named.states.oneOpenPerWorkspace.job).toEqualTypeOf<"read">();
const sync = job<void>({ id: "sync", run() {} });
expectTypeOf(sync.id).toEqualTypeOf<string>();
const base = { name: "Probe", key: "probe" };
defineAddon({ ...base, jobs: { sync } });
defineAddon({
  ...base,
  jobs: { sync: job<void>({ id: "sync", concurrency: "one-per-job", run() {} }) },
});
defineAddon({
  ...base,
  jobs: { sync: addonJob<never, Record<never, never>>({ id: "sync", run() {} }) },
});
// @ts-expect-error A known ID does not widen to another key.
defineAddon({ ...base, jobs: { sync: preset } });
const spec = { id: "sync", run() {} };
const limit = { ...spec, oneOpenPerWorkspace: { job: "sync" } };
const initial = { ...spec, initial: "idle" };
const open = { ...spec, open: ["idle"] };
const moves = { ...spec, moves: {} };
// @ts-expect-error A preset supplies its own workspace limit.
job(limit);
// @ts-expect-error A preset supplies its own initial state.
job(initial);
// @ts-expect-error A preset supplies its own open states.
job(open);
// @ts-expect-error A preset supplies its own transitions.
job(moves);
// @ts-expect-error Wrapped jobs must put workspace limits inside states.
addonJob(limit);
// @ts-expect-error Wrapped jobs must put the initial state inside states.
addonJob(initial);
// @ts-expect-error Wrapped jobs must put open states inside states.
addonJob(open);
// @ts-expect-error Wrapped jobs must put moves inside states.
addonJob(moves);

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
expectTypeOf<RuntimeEnv["jobOptions"]>().toEqualTypeOf<JobOptionsOverride | undefined>();
