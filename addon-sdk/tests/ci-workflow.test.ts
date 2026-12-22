import { existsSync, readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { ciSteps, repoRoot, rootScripts } from "./ci-steps.js";

interface Workflow {
  permissions: Record<string, string>;
  jobs: Record<
    string,
    {
      strategy: { matrix: { include: { "node-version": string; script: string }[] } };
      steps: { run?: string; if?: string }[];
    }
  >;
}

const workflow = parse(
  readFileSync(resolve(repoRoot, ".github/workflows/ci.yml"), "utf8"),
) as Workflow;
const jobs = Object.values(workflow.jobs).flatMap((job) => job.strategy.matrix.include);
const build = "npm run build";
const shards = ciSteps("ci:verify").filter((step) => step.startsWith("npm run verify:examples"));

describe("the ci:verify gate and the CI jobs", () => {
  it("runs each ci:verify step in exactly one job, after the build", () => {
    const [first, ...steps] = ciSteps("ci:verify");
    expect(first).toBe(build);
    expect(new Set(steps).size, "a step is in ci:verify twice").toBe(steps.length);

    // Node 22.13 repeats a part of the suite. Its job is not a part of ci:verify.
    const inJobs = jobs
      .filter(({ script }) => script !== "ci:minimum")
      .flatMap(({ script }) =>
        script.startsWith("ci:") ? ciSteps(script) : [`npm run ${script}`],
      );
    expect(inJobs.toSorted()).toEqual(steps.toSorted());
  });

  it("makes each job build the SDK and then run its script", () => {
    for (const { steps } of Object.values(workflow.jobs)) {
      const verify = steps.findIndex(({ run }) => run === "npm run ${{ matrix.script }}");
      expect(verify, "no step runs the script of the job").toBeGreaterThan(0);
      expect(Object.keys(steps[verify]!)).toEqual(["name", "run"]);
      expect(steps.slice(0, verify)).toContainEqual(
        expect.objectContaining({ if: "matrix.script != 'ci:minimum'", run: build }),
      );
    }
    expect(jobs).toContainEqual({ "node-version": "22.13.0", script: "ci:minimum" });
    expect(workflow.permissions).toEqual({ contents: "read" });
  });

  it("verifies each example in exactly one shard", () => {
    const examples = readdirSync(resolve(repoRoot, "examples"))
      .map((folder) => resolve(repoRoot, "examples", folder, "package.json"))
      .filter((file) => existsSync(file))
      .map((file) => (JSON.parse(readFileSync(file, "utf8")) as { name: string }).name);
    const sharded = shards.flatMap((shard) => {
      const [command, ...names] = rootScripts[shard.replace("npm run ", "")]!.split(" -w ");
      expect(command).toBe("npm run verify");
      return names;
    });
    expect(
      sharded.toSorted(),
      "Add a new example to the verify:examples script that has the least work.",
    ).toEqual(examples.toSorted());
    expect(rootScripts["verify:examples"]!.split(" && ")).toEqual(shards);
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
