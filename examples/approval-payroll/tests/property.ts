import type { CompiledAddon } from "@apet97/clockify-addon-sdk/define";
import { lab, type Lab, type LabOptions } from "./lab.js";

/**
 * A small seeded property runner with the shape of defineInvariants/checkInvariants in
 * @apet97/clockify-addon-sdk/testing: steps with weights, rules checked after every step, rules checked once the
 * work has settled, and a report with the seed and trace of the first violation. It drives this add-on's lab
 * (people, the payroll sink, process restarts) on the Clockify twin. Port it to checkInvariants once that API
 * can act as different people and restart the process.
 */

export interface Random {
  next(): number;
  int(below: number): number;
  chance(p: number): boolean;
  pick<T>(items: readonly T[]): T;
}

/** Mulberry32, the same generator as the SDK's seededRandom. */
export function seededRandom(seed: number): Random {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (below) => Math.floor(next() * below),
    chance: (p) => next() < p,
    pick: (items) => items[Math.floor(next() * items.length)]!,
  };
}

export interface World {
  readonly lab: Lab;
  readonly random: Random;
  readonly seed: number;
  note(line: string): void;
}

export interface Invariant {
  readonly name: string;
  /** Throw, or return false or a message, to report a violation. */
  check(world: World): unknown;
}

export interface Step {
  readonly name: string;
  readonly weight?: number;
  run(world: World): unknown;
}

export interface Suite {
  readonly invariants: readonly Invariant[];
  readonly settled: readonly Invariant[];
  readonly steps: readonly Step[];
  settle(world: World): unknown;
  setup(world: World): unknown;
  readonly lab?: Omit<LabOptions, "addon">;
}

export interface Failure {
  readonly invariant: string;
  readonly seed: number;
  readonly message: string;
  readonly trace: readonly string[];
}

export interface Report {
  readonly ok: boolean;
  readonly runs: number;
  readonly checks: number;
  readonly failures: readonly Failure[];
}

class Violation extends Error {}

export function formatReport(report: Report): string {
  if (report.ok)
    return `${report.runs} runs, ${report.checks} checks, no violation.`;
  return report.failures
    .map(
      (failure) =>
        `${failure.invariant} (seed ${failure.seed}): ${failure.message}\n  ${failure.trace.join("\n  ")}`,
    )
    .join("\n");
}

/** Run seeded random steps in fresh workspaces and check every rule after each step, then after settling. */
export async function checkInvariants(
  options: Suite & {
    readonly addon?: CompiledAddon;
    readonly runs?: number;
    readonly length?: number;
    readonly seed?: number;
  },
): Promise<Report> {
  const runs = options.runs ?? 10;
  const length = options.length ?? 24;
  const first = options.seed ?? 1;
  const total = options.steps.reduce(
    (sum, step) => sum + (step.weight ?? 1),
    0,
  );
  let checks = 0;
  const failures: Failure[] = [];
  for (let run = 0; run < runs && !failures.length; run++) {
    const seed = first + run;
    const trace: string[] = [];
    await using environment = await lab({
      ...options.lab,
      addon: options.addon,
    });
    const world: World = {
      lab: environment,
      random: seededRandom(seed),
      seed,
      note: (line) => trace.push(line),
    };
    const verify = async (rules: readonly Invariant[]) => {
      for (const rule of rules) {
        checks++;
        let outcome: unknown;
        try {
          outcome = await rule.check(world);
        } catch (error) {
          outcome = error instanceof Error ? error.message : String(error);
        }
        if (outcome === false || (typeof outcome === "string" && outcome)) {
          const message =
            outcome === false ? `${rule.name} does not hold.` : String(outcome);
          failures.push({
            invariant: rule.name,
            seed,
            message,
            trace: [
              ...trace,
              ...environment.errors.map((line) => `reported: ${line}`),
            ],
          });
          throw new Violation(message);
        }
      }
    };
    try {
      await options.setup(world);
      for (let index = 0; index < length; index++) {
        let roll = world.random.next() * total;
        const step =
          options.steps.find((item) => (roll -= item.weight ?? 1) < 0) ??
          options.steps.at(-1)!;
        trace.push(`step ${index}: ${step.name}`);
        await step.run(world);
        await environment.idle();
        await verify(options.invariants);
      }
      trace.push("settle");
      await options.settle(world);
      await verify([...options.invariants, ...options.settled]);
    } catch (error) {
      if (!(error instanceof Violation)) throw error;
    }
  }
  return { ok: !failures.length, runs, checks, failures };
}
