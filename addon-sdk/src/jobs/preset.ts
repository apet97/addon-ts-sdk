import type { JobContext } from "./runner";
import { defineJobStates, STANDARD_JOB_STATES, type JobConcurrency } from "./states";

export type JobLimits<Id extends string = string> = {
  parallel: false;
  "one-per-workspace": true;
  "one-per-job": { readonly job: Id };
};

type PresetStates<C extends JobConcurrency = JobConcurrency> = typeof STANDARD_JOB_STATES & {
  readonly oneOpenPerWorkspace: JobLimits[C];
};

export interface JobSpec<
  R,
  Uses extends readonly string[] = readonly string[],
  C extends JobConcurrency = JobConcurrency,
> {
  readonly id: string;
  readonly concurrency?: C;
  readonly uses?: Uses;
  readonly run: (context: JobContext<PresetStates<C>>) => R | Promise<R>;
}

type Preset<R, Uses extends readonly string[], C extends JobConcurrency> = {
  [Mode in C]: Readonly<{
    id: string;
    concurrency: Mode;
    uses: readonly Uses[number][];
    states: PresetStates<Mode>;
    kind: "run";
    run: JobSpec<R, Uses, Mode>["run"];
  }>;
}[C];

/** Pass the preset to createJobRunner and add the subjectId to start a run. */
export function job<R, const Uses extends readonly string[] = readonly []>(
  spec: JobSpec<R, Uses, "parallel"> & { readonly concurrency?: never },
): Preset<R, Uses, "parallel">;
export function job<
  R,
  const Uses extends readonly string[] = readonly [],
  C extends JobConcurrency = JobConcurrency,
>(spec: JobSpec<R, Uses, C> & { readonly concurrency: C }): Preset<R, Uses, C>;
export function job<R, const Uses extends readonly string[] = readonly []>(
  spec: JobSpec<R, Uses>,
): Preset<R, Uses, JobConcurrency>;
export function job<R, const Uses extends readonly string[], C extends JobConcurrency>(
  spec: JobSpec<R, Uses, C>,
) {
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
