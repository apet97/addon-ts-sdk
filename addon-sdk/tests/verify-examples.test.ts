import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";

const scripts = resolve(import.meta.dirname, "../../scripts");
/** The seconds of the last CI runs. What has no entry counts as a usual project. */
const table = {
  tests: {},
  projects: {
    long: 500,
    divided: 100,
    "divided 1/3": 200,
    "divided 2/3": 200,
    "divided 3/3": 200,
    "shapes/slow": 300,
    "shapes/slower": 450,
  },
};

/** Stands in for the creator: a project gets the package.json from the folder of its shape. */
const creator = `import { copyFileSync } from "node:fs";
const [directory, option, shape] = process.argv.slice(2);
if (option !== "--shape") throw new Error("Expected --shape.");
copyFileSync("create-clockify-addon/shapes/" + shape + "/package.json", directory + "/package.json");
`;

/**
 * Run the script in a repository with these examples and shapes. Each entry has the scripts of its project. The creator
 * cannot make a project from a shape without scripts.
 */
function run(projects: Record<string, Record<string, string> | undefined>, ...args: string[]) {
  const root = mkdtempSync(join(tmpdir(), "verify-examples-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  for (const folder of [
    "scripts",
    "examples/a-folder-of-pictures",
    "create-clockify-addon/shapes",
    "create-clockify-addon/bin",
    "node_modules/a-package",
  ])
    mkdirSync(join(root, folder), { recursive: true });
  writeFileSync(join(root, "create-clockify-addon/bin/create-clockify-addon.mjs"), creator);
  for (const name of ["verify-examples.mjs", "by-time.mjs"])
    copyFileSync(join(scripts, name), join(root, "scripts", name));
  writeFileSync(join(root, "scripts/ci-times.json"), JSON.stringify(table));
  for (const [name, own] of Object.entries(projects)) {
    const folder = join(
      root,
      name.startsWith("shapes/") ? "create-clockify-addon" : "examples",
      name,
    );
    mkdirSync(folder);
    if (own)
      writeFileSync(
        join(folder, "package.json"),
        JSON.stringify({ name: "a-project", version: "1.0.0", scripts: own }),
      );
  }
  const words = ["scripts/verify-examples.mjs", ...args];
  const { status, stdout, stderr } = spawnSync(process.execPath, words, {
    cwd: root,
    encoding: "utf8",
  });
  return { status, stdout, stderr };
}

/** `npm run` adds the arguments of a step to its script, so the output shows them. */
const planted = 'node -p "JSON.stringify(process.argv.slice(1))" all-bugs';
const missed = "echo error E_PLANTED_BUG src/a.ts:3 No test notices it. && exit 1";
const projects = {
  plain: { verify: "echo plain is checked" },
  // A generated project: its verify runs the steps in another script.
  strong: {
    verify: "exit 9",
    "verify:steps": "echo strong is checked && npm run planted -- limit-60",
    planted,
  },
  weak: { "verify:steps": "npm run planted && echo weak is checked", planted: missed },
  "shapes/new": { planted },
};

describe("the jobs of the examples", { timeout: 300_000 }, () => {
  it("run the verify of each example, and by itself its step for planted bugs, which has a limit there", () => {
    const { status, stdout } = run({ plain: projects.plain, strong: projects.strong }, "1/1");
    expect(status, stdout).toBe(0);
    for (const name of ["plain", "strong"])
      expect(stdout).toContain(`\n${name} | ${name} is checked\n`);
    expect(stdout.match(/^.* \[.*\]$/gm)).toEqual(['strong | ["all-bugs"]']);
  });

  it("fail on a planted bug that no test notices, also when the verify of the example fails", () => {
    const failing = { "verify:steps": "exit 3 && npm run planted", planted: missed };
    const { status, stdout, stderr } = run({ failing, weak: projects.weak }, "1/1");
    expect(status).toBe(1);
    expect(stdout).toContain("\nweak | weak is checked\n");
    const bug = "Its tests miss planted bugs:\nerror E_PLANTED_BUG src/a.ts:3 No test notices it.";
    expect(stderr.trim()).toBe(
      ["failing: exit 3 ended with 3.", `failing: ${bug}`, `weak: ${bug}`].join("\n"),
    );
  });

  it("try all planted bugs of a new project from each shape, in a folder of its own", () => {
    const where = `node -p "process.cwd() + ' ' + require('fs').existsSync('node_modules/a-package')"`;
    const { status, stdout, stderr } = run(
      { "shapes/first": { planted: where }, "shapes/second": { planted: missed } },
      "1/1",
    );
    expect(status).toBe(1);
    expect(stderr.trim()).toBe(
      "shapes/second: Its tests miss planted bugs:\nerror E_PLANTED_BUG src/a.ts:3 No test notices it.",
    );
    const [, folder] = /^shapes\/first \| (\S+) true$/m.exec(stdout) ?? [];
    expect(folder, stdout).toMatch(/shape-\w+$/);
    expect(existsSync(folder!)).toBe(false);
  });

  it("go on after a shape that gives no project, and name it", () => {
    const { status, stdout, stderr } = run(
      { "shapes/first": undefined, "shapes/second": { planted } },
      "1/1",
    );
    expect(status).toBe(1);
    expect(stderr).toContain("\nshapes/first: Command failed: ");
    expect(stdout).toContain('shapes/second | ["all-bugs"]');
  });

  it.each([
    ["long", 2],
    ["divided", 3],
  ])(
    "take an example that is too long for one job as its checks and pieces of its planted bugs: %s has %i",
    (name, count) => {
      const pieces = Array.from({ length: count }, (_, index) => `${index + 1}/${count}`);
      const own = {
        "verify:steps": "echo it is checked && npm run planted -- limit-60",
        planted,
      };
      const { status, stdout, stderr } = run({ [name]: own }, "1/1");
      expect(status, stderr).toBe(0);
      expect(stdout.match(/^.* \| (?:\[.*\]|it is checked)$/gm)?.toSorted()).toEqual([
        ...pieces.map((piece) => `${name} ${piece} | ["all-bugs","--part","${piece}"]`),
        `${name} | it is checked`,
      ]);
      // The next table gets the time of each item from this line.
      const times = /\nTimes: (.*)\n$/.exec(stdout)?.[1] ?? "";
      expect(
        times
          .replaceAll(/ \d+ s/g, "")
          .split(", ")
          .toSorted(),
      ).toEqual([name, ...pieces.map((piece) => `${name} ${piece}`)]);
    },
  );

  it("check two projects at once", () => {
    /** Ends well only when the other project begins within 20 s. */
    const meets = (own: string, other: string) =>
      `node -e "const fs = require('fs'); fs.writeFileSync('../${own}', ''); const end = Date.now() + 20000; const wait = () => fs.existsSync('../${other}') || (Date.now() < end ? setTimeout(wait, 50) : process.exit(1)); wait()"`;
    const { status, stdout, stderr } = run(
      { first: { verify: meets("a", "b") }, second: { verify: meets("b", "a") } },
      "1/1",
    );
    expect(status, stderr).toBe(0);
    expect(stdout).toMatch(/\nTimes: first \d+ s, second \d+ s\n$/);
  });

  it("give the planted bugs of each project three cores on Linux, and its verify all of them", () => {
    const all = availableParallelism();
    const cores = `node -p "'cores ' + require('os').availableParallelism()"`;
    const own = { "verify:steps": `${cores} && npm run planted`, planted: cores };
    const { status, stdout, stderr } = run({ first: own, second: own }, "1/1");
    expect(status, stderr).toBe(0);
    const some = process.platform === "linux" ? Math.min(3, all) : all;
    for (const name of ["first", "second"])
      expect(stdout.match(new RegExp(`(?<=^${name} \\| cores )\\d+$`, "gm"))).toEqual([
        String(all),
        String(some),
      ]);
  });

  it("have each project once, also when there are more jobs than projects", () => {
    const listed = (parts: number) =>
      Array.from({ length: parts }, (_, index) => {
        const { status, stdout } = run(projects, `${index + 1}/${parts}`, "--list");
        expect(status).toBe(0);
        return stdout.split("\n").filter(Boolean);
      });
    expect(listed(3).map((names) => names.length)).toEqual([2, 1, 1]);
    expect(listed(5).flat().toSorted()).toEqual(["plain", "shapes/new", "strong", "weak"]);
  });

  it("begin with the slowest one", () => {
    const { plain, strong } = projects;
    const { stdout } = run(
      { plain, strong, "shapes/slow": { planted }, "shapes/slower": { planted } },
      "1/1",
      "--list",
    );
    expect(stdout.split("\n").slice(0, 2)).toEqual(["shapes/slower", "shapes/slow"]);
  });

  it.each([[], ["3/2"], ["0/2"], ["all"], ["1/1", "--lits"]])(
    "refuse a command that names no part: %j",
    (...args) => {
      const { status, stderr } = run(projects, ...args);
      expect({ status, stderr }).toEqual({
        status: 2,
        stderr: "Usage: node scripts/verify-examples.mjs <part>/<parts> [--list]\n",
      });
    },
  );
});
