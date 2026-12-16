import type { JobContext } from "./runner";
import { defineJobStates, STANDARD_JOB_STATES, type JobConcurrency } from "./states";

const stateFields = ["oneOpenPerWorkspace", "initial", "open", "moves"] as const;
export type WrappedJobFields = { readonly [K in (typeof stateFields)[number]]?: never };

export function misplacedStateField(spec: object) {
  return stateFields.find((field) => field in spec);
}

export type JobLimits<Id extends string = string> = {
  parallel: false;
  "one-per-workspace": true;
  "one-per-job": { readonly job: Id };
};

type PresetStates<
  C extends JobConcurrency = JobConcurrency,
  Id extends string = string,
> = typeof STANDARD_JOB_STATES & {
  readonly oneOpenPerWorkspace: JobLimits<Id>[C];
};

export interface JobSpec<
  R,
  Uses extends readonly string[] = readonly string[],
  C extends JobConcurrency = JobConcurrency,
  Id extends string = string,
> extends WrappedJobFields {
  readonly id: Id;
  readonly states?: never;
  readonly concurrency?: C;
  readonly uses?: Uses;
  readonly run: (context: JobContext<PresetStates<C, Id>>) => R | Promise<R>;
}

export type Preset<
  R,
  Uses extends readonly string[],
  Id extends string,
  C extends JobConcurrency = JobConcurrency,
> = {
  [Mode in C]: Readonly<{
    id: Id;
    concurrency: Mode;
    uses: readonly Uses[number][];
    states: PresetStates<Mode, Id>;
    kind: "run";
    run: JobSpec<R, Uses, Mode, Id>["run"];
  }>;
}[C] &
  WrappedJobFields;

/** Pass the preset to createJobRunner and add the subjectId to start a run. */
export function job<
  R,
  const Uses extends readonly string[] = readonly [],
  const Id extends string = string,
>(
  spec: JobSpec<R, Uses, "parallel", Id> & { readonly concurrency?: never },
): Preset<R, Uses, Id, "parallel">;
export function job<
  R,
  const Uses extends readonly string[] = readonly [],
  C extends JobConcurrency = JobConcurrency,
  const Id extends string = string,
>(spec: JobSpec<R, Uses, C, Id> & { readonly concurrency: C }): Preset<R, Uses, Id, C>;
export function job<
  R,
  const Uses extends readonly string[] = readonly [],
  const Id extends string = string,
>(spec: JobSpec<R, Uses, JobConcurrency, Id>): Preset<R, Uses, Id>;
export function job<R, const Uses extends readonly string[], C extends JobConcurrency>(
  spec: Omit<JobSpec<R, Uses, C>, "states"> & { readonly states?: unknown },
) {
  if ("states" in spec && spec.states !== undefined)
    throw new TypeError("The job preset supplies its own states.");
  const field = misplacedStateField(spec);
  if (field) throw new TypeError(`The job preset supplies its own ${field}.`);
  if (!spec.id.trim()) throw new TypeError("Set the job ID.");
  const concurrency = spec.concurrency ?? "parallel";
  const states: PresetStates = defineJobStates({
    ...STANDARD_JOB_STATES,
    oneOpenPerWorkspace: jobLimit(spec.id, concurrency),
  });
  return Object.freeze({
    id: spec.id,
    concurrency,
    uses: Object.freeze([...(spec.uses ?? [])]),
    states,
    kind: "run" as const,
    run: spec.run,
  });
}

export function jobLimit<C extends JobConcurrency>(id: string, concurrency: C): JobLimits[C] {
  const limits: JobLimits = {
    parallel: false,
    "one-per-workspace": true,
    "one-per-job": { job: id },
  };
  return limits[concurrency];
}
