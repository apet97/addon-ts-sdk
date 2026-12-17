interface JobKindSpec<S extends string> {
  readonly from: readonly S[];
  readonly running: S;
  readonly succeeded: S;
  readonly failed: S;
  readonly interrupted: S;
}

export type JobConcurrency = "parallel" | "one-per-workspace" | "one-per-job";

export interface JobStateTableSpec<S extends string = string, K extends string = string> {
  readonly states: readonly S[];
  readonly initial: S;
  readonly open: readonly S[];
  /** True reserves the whole installation. A job key shares one slot across its stages. A list limits each named kind separately. */
  readonly oneOpenPerWorkspace?: boolean | readonly K[] | { readonly job: string };
  readonly moves: Readonly<Record<S, readonly S[]>>;
  readonly kinds: Readonly<Record<K, JobKindSpec<S>>>;
}

export type State<T extends JobStateTableSpec> = T["states"][number];
export type Kind<T extends JobStateTableSpec> = keyof T["kinds"] & string;

function names(value: unknown, field: string, allowed?: ReadonlySet<string>): string[] {
  if (!Array.isArray(value)) throw new TypeError(`Use an array for ${field}.`);
  const seen = new Set<string>();
  for (const name of value) {
    if (
      typeof name !== "string" ||
      !name.trim() ||
      seen.has(name) ||
      (allowed && !allowed.has(name))
    ) {
      throw new Error(`Invalid or duplicate name "${String(name)}" in ${field}.`);
    }
    seen.add(name);
  }
  return [...seen];
}

/** Checks each move and takes a fixed copy of the declaration. */
export function defineJobStates<const T extends JobStateTableSpec>(spec: T): T {
  const states = new Set(names(spec.states, "states"));
  if (!states.size) throw new Error("Declare the job states.");
  names([spec.initial], "initial", states);
  const open = names(spec.open, "open", states);
  names(Object.keys(spec.moves), "moves", states);
  const moves = Object.fromEntries(
    [...states].map((state) => {
      if (!Object.hasOwn(spec.moves, state)) throw new Error(`Declare the moves for ${state}.`);
      return [state, Object.freeze(names(spec.moves[state], `moves.${state}`, states))];
    }),
  );
  const keys = new Set(names(Object.keys(spec.kinds), "kinds"));
  if (!keys.size) throw new Error("Declare at least one job kind.");
  const limit = spec.oneOpenPerWorkspace;
  if (limit !== undefined && typeof limit !== "boolean") {
    if ("job" in limit) names([limit.job], "job");
    else names(limit, "oneOpenPerWorkspace", keys);
  }
  const runningStates = new Set(Object.values(spec.kinds).map((kind) => kind.running));
  if (runningStates.has(spec.initial))
    throw new Error("The initial state cannot be a running state.");
  const kinds = Object.fromEntries(
    Object.entries(spec.kinds).map(([name, kind]) => {
      const from = names(kind.from, `${name}.from`, states);
      if (!from.length) throw new Error(`Declare a start state for ${name}.`);
      names([kind.running], `${name}.running`, states);
      const check = (from: string, to: string) => {
        if (!moves[from].includes(to)) {
          throw new Error(`Job ${name} does not allow the move ${from} -> ${to}.`);
        }
      };
      for (const state of from) check(state, kind.running);
      for (const outcome of ["succeeded", "failed", "interrupted"] as const) {
        names([kind[outcome]], `${name}.${outcome}`, states);
        if (runningStates.has(kind[outcome]))
          throw new Error(
            `Job ${name} cannot use the running state ${kind[outcome]} as its ${outcome} state. Pick a state that no job kind runs in.`,
          );
        if (
          limit &&
          (!Array.isArray(limit) || limit.length) &&
          !open.includes(kind.running) &&
          open.includes(kind[outcome])
        ) {
          throw new Error(
            `Job ${name} must keep its running state open before an open ${outcome} state.`,
          );
        }
        check(kind.running, kind[outcome]);
      }
      return [name, Object.freeze({ ...kind, from: Object.freeze(from) })];
    }),
  );
  return Object.freeze({
    ...spec,
    states: Object.freeze([...states]),
    open: Object.freeze(open),
    moves: Object.freeze(moves),
    kinds: Object.freeze(kinds),
    ...(limit &&
      typeof limit === "object" && {
        oneOpenPerWorkspace: Object.freeze("job" in limit ? { ...limit } : [...limit]),
      }),
  });
}

export const STANDARD_JOB_STATES = defineJobStates({
  states: ["idle", "running", "succeeded", "failed", "interrupted"],
  initial: "idle",
  open: ["idle", "running"],
  moves: {
    idle: ["running"],
    running: ["succeeded", "failed", "interrupted"],
    succeeded: ["running"],
    failed: ["running"],
    interrupted: ["running"],
  },
  kinds: {
    run: {
      from: ["idle", "succeeded", "failed", "interrupted"],
      running: "running",
      succeeded: "succeeded",
      failed: "failed",
      interrupted: "interrupted",
    },
  },
});
