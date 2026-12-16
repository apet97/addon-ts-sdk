import { defineJobStates, STANDARD_JOB_STATES, type JobStateTableSpec } from "../jobs";
import { AddonDefinitionError } from "./common";
import type { JobDefinition } from "./jobs";
import type { Uses } from "./policy";
import type { Values } from "./settings";

type Declaration = JobDefinition<Uses, Values>;
interface SharedStates extends JobStateTableSpec {
  readonly kinds: Record<string, JobStateTableSpec["kinds"][string]>;
  readonly oneOpenPerWorkspace: true | string[];
}

export interface Machine {
  readonly name: string;
  readonly spec: Declaration;
  readonly table: JobStateTableSpec;
  readonly kinds: readonly string[];
  readonly kind: string;
}

export function storedKind(name: string, kind: string) {
  return JSON.stringify([name, kind]);
}

/** Share one runner for jobs with the same state graph. Persist job and stage names together. */
export function jobMachines(jobs: Readonly<Record<string, Declaration>> = {}): Machine[] {
  const groups = new Map<string, SharedStates>();
  return Object.entries(jobs).map(([name, spec]) => {
    if (!name.trim()) throw new AddonDefinitionError("Provide a job name.");
    const custom = "kinds" in spec ? spec : spec.states;
    if (!custom && typeof spec.run !== "function")
      throw new AddonDefinitionError(`Missing run method for job ${name}.`);
    if (
      spec.concurrency !== undefined &&
      spec.concurrency !== "parallel" &&
      spec.concurrency !== "one-per-workspace"
    )
      throw new AddonDefinitionError(`Unsupported job concurrency for ${name}.`);
    const source: JobStateTableSpec = custom ? defineJobStates(custom) : STANDARD_JOB_STATES;
    const kinds = Object.keys(source.kinds);
    const kind = spec.kind ?? kinds[0];
    if (!kinds.includes(kind)) throw new AddonDefinitionError(`Unknown job kind ${kind}.`);
    const limit =
      spec.concurrency === undefined
        ? source.oneOpenPerWorkspace
        : spec.concurrency === "one-per-workspace";
    const global = limit === true && kinds.length > 1;
    const { states, initial, moves, open } = source;
    const shape = JSON.stringify([states, initial, moves, open, global]);
    const table: SharedStates = groups.get(shape) ?? {
      states,
      initial,
      moves,
      open,
      kinds: {},
      oneOpenPerWorkspace: global ? true : [],
    };
    groups.set(shape, table);
    for (const stage of kinds) {
      const key = storedKind(name, stage);
      table.kinds[key] = source.kinds[stage];
      if (
        table.oneOpenPerWorkspace !== true &&
        (limit === true || (limit && limit.includes(stage)))
      )
        table.oneOpenPerWorkspace.push(key);
    }
    return { name, spec, kind, kinds, table };
  });
}
