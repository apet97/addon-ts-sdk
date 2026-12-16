import type { JobContext } from "./runner";
import { defineJobStates, STANDARD_JOB_STATES, type JobConcurrency } from "./states";

type PresetStates = typeof STANDARD_JOB_STATES & {
  readonly oneOpenPerWorkspace: boolean | { readonly job: string };
};

export interface JobSpec<R, Uses extends readonly string[] = readonly string[]> {
  readonly id: string;
  readonly concurrency?: JobConcurrency;
  readonly uses?: Uses;
  readonly run: (context: JobContext<PresetStates>) => R | Promise<R>;
}

/** Pass the preset to createJobRunner and add the subjectId to start a run. */
export function job<R, const Uses extends readonly string[] = readonly []>(spec: JobSpec<R, Uses>) {
  if (!spec.id.trim()) throw new TypeError("Set the job ID.");
  const concurrency = spec.concurrency ?? "parallel";
  const states: PresetStates = defineJobStates({
    ...STANDARD_JOB_STATES,
    oneOpenPerWorkspace:
      concurrency === "one-per-job" ? { job: spec.id } : concurrency === "one-per-workspace",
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
