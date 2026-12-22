import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";

const script = resolve(import.meta.dirname, "../../scripts/verify-examples.mjs");

/** Run the script in a repository with one example for each entry, whose package.json has these scripts. */
function run(examples: Record<string, Record<string, string>>, ...args: string[]) {
  const root = mkdtempSync(join(tmpdir(), "verify-examples-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  for (const [name, scripts] of Object.entries(examples)) {
    mkdirSync(join(root, "examples", name), { recursive: true });
    writeFileSync(
      join(root, "examples", name, "package.json"),
      JSON.stringify({ name, version: "1.0.0", scripts }),
    );
  }
  mkdirSync(join(root, "examples", "a-folder-of-pictures"));
  const { status, stdout, stderr } = spawnSync(process.execPath, [script, ...args], {
    cwd: root,
    encoding: "utf8",
  });
  return { status, stdout, stderr };
}

/** `npm run` adds the arguments of a step to its script, so the output shows them. */
const planted = 'node -p "JSON.stringify(process.argv.slice(1))" all-bugs';
const projects = {
  plain: { verify: "echo plain is checked" },
  strong: { verify: "echo strong is checked && npm run planted -- limit-60", planted },
  weak: {
    verify: "npm run planted && echo weak is checked",
    planted: "echo warning E_PLANTED_BUG src/a.ts:3 No test notices it.",
  },
};

describe("the jobs of the examples", { timeout: 60_000 }, () => {
  it("verify each project without its planted bugs", () => {
    const { status, stdout } = run(projects, "verify", "1/1");
    expect(status, stdout).toBe(0);
    for (const name of Object.keys(projects)) expect(stdout).toContain(`\n${name} is checked`);
    expect(stdout).not.toMatch(/all-bugs|E_PLANTED/);
  });

  it("try all planted bugs of each project that has the step, and fail on one that no test notices", () => {
    const { status, stdout, stderr } = run(projects, "planted", "1/1");
    expect(status).toBe(1);
    // The limit of the step in verify is not for this job.
    expect(stdout).toContain('["all-bugs"]');
    expect(stderr).toContain(
      "weak: Its tests miss planted bugs:\nwarning E_PLANTED_BUG src/a.ts:3 No test notices it.",
    );
    expect(stdout + stderr).not.toMatch(/checked|plain/);
    expect(run({ strong: projects.strong }, "planted", "1/1").status).toBe(0);
  });

  it("go on after a project that fails, and name it", () => {
    const { status, stdout, stderr } = run(
      { first: { verify: "exit 3" }, second: { verify: "echo second is checked" } },
      "verify",
      "1/1",
    );
    expect(status).toBe(1);
    expect(stdout).toContain("\nsecond is checked");
    expect(stderr).toContain("first: exit 3 ended with 3.");
  });

  it("have each project once, also when there are more jobs than projects", () => {
    const listed = (mode: string, parts: number) =>
      Array.from({ length: parts }, (_, index) => {
        const { status, stdout } = run(projects, mode, `${index + 1}/${parts}`, "--list");
        expect(status).toBe(0);
        return stdout.split("\n").filter(Boolean);
      });
    expect(listed("verify", 2).map((names) => names.length)).toEqual([2, 1]);
    expect(listed("verify", 4).flat().toSorted()).toEqual(["plain", "strong", "weak"]);
    expect(listed("planted", 3).flat().toSorted()).toEqual(["strong", "weak"]);
  });

  it.each([[], ["verify"], ["verify", "3/2"], ["all", "1/1"], ["verify", "1/1", "--lits"]])(
    "refuse a command that names no part: %j",
    (...args) => {
      const { status, stderr } = run(projects, ...args);
      expect({ status, stderr }).toEqual({
        status: 2,
        stderr: "Usage: node scripts/verify-examples.mjs verify|planted <part>/<parts> [--list]\n",
      });
    },
  );
});
