import { defineJobStates, STANDARD_JOB_STATES, type JobStateTableSpec } from "../jobs";
import { jobLimit } from "../jobs/preset";
import { AddonDefinitionError } from "./common";
import type { JobDefinition } from "./jobs";
import type { Uses } from "./policy";
import type { Values } from "./settings";

type Declaration = JobDefinition<Uses, Values>;
export interface Machine {
  readonly name: string;
  readonly spec: Declaration;
  readonly table: JobStateTableSpec;
  readonly source: JobStateTableSpec;
  readonly kinds: readonly string[];
  readonly kind: string;
}

export function storedKind(name: string, kind: string) {
  return JSON.stringify([name, kind]);
}

function validateStates(name: string, states: JobStateTableSpec) {
  try {
    return defineJobStates(states);
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : "Invalid job states.";
    throw new AddonDefinitionError(`Job ${name}: ${detail}`, { cause });
  }
}

function matchesLimit(required: boolean | { job: string }, declared: unknown) {
  if (typeof required === "boolean") return declared === required;
  return (
    typeof declared === "object" &&
    declared !== null &&
    "job" in declared &&
    declared.job === required.job
  );
}

export function jobMachines(jobs: Readonly<Record<string, Declaration>> = {}): Machine[] {
  if (Array.isArray(jobs)) throw new AddonDefinitionError("Declare jobs in a map keyed by name.");
  return Object.entries(jobs).map(([name, spec]) => {
    if (!name.trim()) throw new AddonDefinitionError("Provide a job name.");
    if (spec.id !== undefined && spec.id !== name)
      throw new AddonDefinitionError(`Job ID must match its name ${name}.`);
    const custom = "kinds" in spec ? spec : spec.states;
    if (!custom && typeof spec.run !== "function")
      throw new AddonDefinitionError(`Missing run method for job ${name}.`);
    const concurrency: unknown = spec.concurrency;
    if (
      concurrency !== undefined &&
      concurrency !== "parallel" &&
      concurrency !== "one-per-workspace" &&
      concurrency !== "one-per-job"
    )
      throw new AddonDefinitionError(`Unsupported job concurrency for ${name}.`);
    const original: JobStateTableSpec = custom ?? STANDARD_JOB_STATES;
    const declared = original.oneOpenPerWorkspace;
    const required = jobLimit(name, concurrency ?? "parallel");
    if (concurrency !== undefined && declared !== undefined && !matchesLimit(required, declared))
      throw new AddonDefinitionError(
        `Job ${name}: concurrency conflicts with oneOpenPerWorkspace.`,
      );
    const source = validateStates(name, {
      ...original,
      oneOpenPerWorkspace: declared ?? required,
    });
    const kinds = Object.keys(source.kinds);
    const kind = spec.kind ?? kinds[0];
    if (!kinds.includes(kind)) throw new AddonDefinitionError(`Unknown job kind ${kind}.`);
    const limit = source.oneOpenPerWorkspace;
    const table = validateStates(name, {
      ...source,
      kinds: Object.fromEntries(
        kinds.map((stage) => [storedKind(name, stage), source.kinds[stage]]),
      ),
      oneOpenPerWorkspace: Array.isArray(limit)
        ? limit.map((stage) => storedKind(name, stage))
        : limit,
    });
    return { name, spec, kind, kinds, table, source };
  });
}
