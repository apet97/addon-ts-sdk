import { existsSync, readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { ciSteps, expand, repoRoot, rootScripts } from "./ci-steps.js";

interface Job {
  strategy: { matrix: { include: { "node-version": string; script: string }[] } };
  steps: { uses?: string; run?: string; if?: string; with?: Record<string, unknown> }[];
}
interface Workflow {
  permissions: Record<string, string>;
  jobs: Record<string, Job>;
}

const workflow = parse(
  readFileSync(resolve(repoRoot, ".github/workflows/ci.yml"), "utf8"),
) as Workflow;
const jobs = Object.values(workflow.jobs).flatMap((job) =>
  job.strategy.matrix.include.map((entry) => ({
    ...entry,
    commands: commandsOf(job, entry.script),
  })),
);
// Node 22.13 repeats a part of the suite. Its job is not a part of ci:verify.
const parts = jobs.filter(({ script }) => script !== "ci:minimum");
const build = "npm run build";
const shards = ciSteps("ci:verify").filter((step) => step.startsWith("npm run verify:examples"));

/** Whether a step with this condition runs in the job of the script. */
function runsIn(script: string, condition: string | undefined): boolean {
  if (condition === undefined) return true;
  return condition.split(" && ").every((term) => {
    const match = /^matrix\.script (==|!=) '([^']+)'$/.exec(term);
    if (match === null) throw new Error(`This test cannot evaluate the condition ${condition}.`);
    return (match[1] === "==") === (match[2] === script);
  });
}

/** The shell commands that the job of one script runs, in order. */
function commandsOf(job: Job, script: string): string[] {
  return job.steps
    .filter((step) => step.run !== undefined && runsIn(script, step.if))
    .flatMap((step) => step.run!.replace("${{ matrix.script }}", script).trim().split("\n"))
    .flatMap(expand);
}

describe("the ci:verify gate and the CI jobs", () => {
  it("runs each ci:verify step in exactly one job", () => {
    const steps = ciSteps("ci:verify");
    expect(new Set(steps).size, "a step is in ci:verify twice").toBe(steps.length);
    expect(parts.flatMap(({ script }) => expand(`npm run ${script}`)).toSorted()).toEqual(
      steps.toSorted(),
    );
  });

  it("checks the committed generated files before a build writes them again", () => {
    const check = "npm run verify:generated";
    const runs = [ciSteps("ci:verify"), ...parts.map(({ commands }) => commands)].filter((run) =>
      run.includes(check),
    );
    expect(runs).toHaveLength(2);
    for (const run of runs) expect(run.slice(0, run.indexOf(check))).not.toContain(build);
  });

  it("builds the SDK once in each Node 24 job, before the steps that need it", () => {
    for (const { script, commands } of parts) {
      expect(
        commands.filter((command) => command === build),
        script,
      ).toHaveLength(1);
      const [first] = expand(`npm run ${script}`);
      if (script !== "ci:sdk")
        expect(commands.indexOf(build), script).toBeLessThan(commands.indexOf(first!));
    }
  });

  it("lets no job skip its script or ignore a failure", () => {
    for (const job of Object.values(workflow.jobs)) {
      expect(job).not.toHaveProperty("if");
      for (const part of [job, ...job.steps]) expect(part).not.toHaveProperty("continue-on-error");
      const verify = job.steps.find(({ run }) => run === "npm run ${{ matrix.script }}");
      expect(Object.keys(verify ?? {})).toEqual(["name", "run"]);
    }
    expect(workflow.permissions).toEqual({ contents: "read" });
  });

  it("runs ci:minimum on Node 22.13.0 and every other script on Node 24", () => {
    for (const { script, "node-version": version } of jobs)
      expect(version, script).toBe(script === "ci:minimum" ? "22.13.0" : "24.x");
    expect(jobs.map(({ script }) => script)).toContain("ci:minimum");
    for (const { steps } of Object.values(workflow.jobs))
      expect(
        steps
          .filter(({ uses }) => uses?.startsWith("actions/setup-node@"))
          .map((step) => step.with?.["node-version"]),
      ).toEqual(["${{ matrix.node-version }}"]);
  });

  it("verifies each example in exactly one shard", () => {
    const examples = readdirSync(resolve(repoRoot, "examples"))
      .map((folder) => resolve(repoRoot, "examples", folder, "package.json"))
      .filter((file) => existsSync(file))
      .map((file) => (JSON.parse(readFileSync(file, "utf8")) as { name: string }).name);
    const sharded = shards.flatMap((shard) => {
      const [command, ...names] = rootScripts[shard.replace("npm run ", "")]!.split(" -w ");
      expect(command).toBe("node scripts/verify-examples.mjs");
      return names;
    });
    expect(
      sharded.toSorted(),
      "Add a new example to the verify:examples script that has the least work.",
    ).toEqual(examples.toSorted());
    expect(rootScripts["verify:examples"]!.split(" && ")).toEqual(shards);
  });

  it("tries the planted bugs of each example with a spec in exactly one part", () => {
    const planted = readdirSync(resolve(repoRoot, "examples"))
      .map((folder) => resolve(repoRoot, "examples", folder, "package.json"))
      .filter((file) => existsSync(file))
      .map((file) => JSON.parse(readFileSync(file, "utf8")) as { name: string; scripts: object })
      .filter(({ scripts }) => "planted" in scripts)
      .map(({ name }) => name);
    const plantedParts = ciSteps("ci:verify").filter((step) =>
      step.startsWith("npm run verify:planted"),
    );
    const tried = plantedParts.flatMap((part) => {
      const [command, ...names] = rootScripts[part.replace("npm run ", "")]!.split(" -w ");
      expect(command).toBe("node scripts/verify-examples.mjs --planted");
      return names;
    });
    expect(tried.toSorted()).toEqual(planted.toSorted());
    expect(rootScripts["verify:planted"]!.split(" && ")).toEqual(plantedParts);
  });

  it("packs without the prepack chain, because ci:verify runs each of its steps", () => {
    expect(rootScripts["pack:dry-run"]!.split(" && ")).toEqual(
      ["@apet97/clockify-addon-sdk", "create-clockify-addon"].map(
        (name) => `npm pack --dry-run --ignore-scripts -w ${name}`,
      ),
    );
    const { scripts } = JSON.parse(readFileSync("package.json", "utf8")) as {
      scripts: { prepack: string };
    };
    const covered = ciSteps("ci:verify");
    for (const step of scripts.prepack.split(" && "))
      expect(covered).toContain(step === "npm run test" ? "npm run test:coverage" : step);
  });
});
