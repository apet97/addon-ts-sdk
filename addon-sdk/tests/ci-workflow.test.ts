import { execFileSync, execSync } from "node:child_process";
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
// The jobs on Node 22.13 repeat a part of the suite. They are not parts of ci:verify.
const parts = jobs.filter((job) => job["node-version"] === "24.x");
const build = "npm run build";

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

  it("runs each test script of the root in a job", () => {
    const tests = Object.keys(rootScripts).filter((name) => name.endsWith(":test"));
    expect(tests).toContain("pair:test");
    for (const name of tests) expect(ciSteps("ci:verify")).toContain(`npm run ${name}`);
  });

  it("runs each check of ci:sdk before a push, except the slow and the online ones", () => {
    const plan = execFileSync(process.execPath, ["scripts/verify-full.mjs", "--list"], {
      cwd: repoRoot,
      encoding: "utf8",
    }).match(/npm (run )?[\w:-]+/g);
    expect(ciSteps("ci:sdk").filter((step) => !plan!.includes(step))).toEqual([
      "npm run verify:deps",
      "npm run verify:marketplace-docs",
      "npm run test:coverage", // verify:full runs the same tests without the coverage.
      "npm run verify:dist",
      "npm run audit:prod",
      "npm run audit:all",
    ]);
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

  it("runs every test project and every shard, and repeats all but workerd on Node 22.13.0", () => {
    const { scripts } = JSON.parse(readFileSync("package.json", "utf8")) as {
      scripts: Record<string, string | undefined>;
    };
    /** The shares of the test projects that the commands run, for example "creator 1/2". */
    const shares = (commands: readonly string[]) =>
      commands.flatMap((command) => {
        const line = rootScripts[command.replace("npm run ", "")]?.replace("npm run build && ", "");
        const match =
          /^npm run (test:\S+) -w @apet97\/clockify-addon-sdk(?: -- --shard=(\S+))?$/.exec(
            line ?? "",
          );
        const run = scripts[match?.[1] ?? ""] ?? "";
        return [...run.matchAll(/--project (\S+)/g)].map(
          ([, project]) => `${project} ${match?.[2] ?? "1/1"}`,
        );
      });
    const projects = [...readFileSync("vitest.config.mts", "utf8").matchAll(/ name: "(\w+)"/g)].map(
      ([, project]) => project!,
    );
    /** The creator is slower on the oldest Node, so its tests have one part more there. */
    const all = (count: number) =>
      projects.flatMap((project) =>
        ["creator", "built"].includes(project)
          ? Array.from({ length: count }, (_, part) => `${project} ${part + 1}/${count}`)
          : [`${project} 1/1`],
      );
    expect(projects).toHaveLength(4);
    expect(shares(ciSteps("ci:verify")).toSorted()).toEqual(all(3).toSorted());
    const oldest = jobs.filter((job) => job["node-version"] !== "24.x");
    expect(new Set(oldest.map((job) => job["node-version"]))).toEqual(new Set(["22.13.0"]));
    expect(shares(oldest.flatMap(({ commands }) => commands)).toSorted()).toEqual(
      all(4)
        .filter((share) => share !== "workerd 1/1")
        .toSorted(),
    );
    for (const { steps } of Object.values(workflow.jobs))
      expect(
        steps
          .filter(({ uses }) => uses?.startsWith("actions/setup-node@"))
          .map((step) => step.with?.["node-version"]),
      ).toEqual(["${{ matrix.node-version }}"]);
  });

  it("checks each example and each shape in one job, with all its planted bugs", () => {
    const folder = resolve(repoRoot, "examples");
    const has = (name: string, file: string) => existsSync(resolve(folder, name, file));
    const examples = readdirSync(folder).filter((name) => has(name, "package.json"));
    const shapes = readdirSync(resolve(repoRoot, "create-clockify-addon/shapes"));
    expect(shapes).toContain("team-report");
    const steps = rootScripts["verify:examples"]!.split(" && ");
    expect(
      ciSteps("ci:verify").filter((step) => step.startsWith("npm run verify:examples")),
    ).toEqual(steps);
    // Each job lists its own projects.
    const listed = steps.flatMap((step, index) => {
      const command = `node scripts/verify-examples.mjs ${index + 1}/${steps.length}`;
      expect(rootScripts[step.replace("npm run ", "")]).toBe(command);
      return execSync(`${command} --list`, { cwd: repoRoot, encoding: "utf8" })
        .split("\n")
        .filter(Boolean);
    });
    // An example that takes too long for one job also has an item for each piece of its planted bugs.
    const names = [...examples, ...shapes.map((name) => `shapes/${name}`)];
    const pieces = names.flatMap((name) => {
      const first = listed.find((item) => item.startsWith(`${name} 1/`));
      const count = Number(first?.split("/").at(-1) ?? 0);
      return Array.from({ length: count }, (_, index) => `${name} ${index + 1}/${count}`);
    });
    expect(listed.toSorted()).toEqual([...names, ...pieces].toSorted());
    // The creator writes the step for planted bugs into each project with a spec, so no example can lack it.
    const planted = examples.filter((name) => {
      const file = resolve(folder, name, "package.json");
      const { scripts } = JSON.parse(readFileSync(file, "utf8")) as {
        scripts: Record<string, string | undefined>;
      };
      return scripts["verify:steps"]?.includes(" && npm run planted ");
    });
    expect(planted).toEqual(examples.filter((name) => has(name, "addon.spec.json")));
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
    // The tests of the prepack chain run as test:coverage and the shards of test:creator.
    for (const step of scripts.prepack.split(" && "))
      if (step !== "npm run test") expect(covered).toContain(step);
  });
});
