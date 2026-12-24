import { execSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import type { TestSpecification, Vitest } from "vitest/node";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import config from "../vitest.config.mjs";
import { secondsOf, times } from "../../scripts/by-time.mjs";
import { ByTime } from "./by-time.mjs";

const slow = Object.keys(times.tests);
const project = { name: "creator", config: { sequence: { groupOrder: 0 }, isolate: true } };
const files = [...slow, "a-new-file", "another-new-file"].map(
  (name) => ({ moduleId: name + ".test.ts", project }) as TestSpecification,
);
const names = (list: readonly TestSpecification[]) =>
  list.map(({ moduleId }) => moduleId.replace(".test.ts", ""));

/** What Vitest asks in the job that runs this part, or all files. One of them can have failed in the last run. */
const job = (index?: number, count?: number, failed?: TestSpecification) =>
  new ByTime({
    config: { root: "", ...(count && { shard: { index, count } }) },
    cache: {
      getTestSpecificationResult: (file: TestSpecification) =>
        file === failed ? { failed: true, duration: 1 } : undefined,
    },
  } as unknown as Vitest);

describe("the parts of the creator tests", () => {
  it.each([1, 2, 3, 4, 5])("hold each file once, also a new one, with %i parts", async (count) => {
    const parts = await Promise.all(
      Array.from({ length: count }, (_, index) =>
        // Each job lists the files for itself, so another order must give the same parts.
        job(index + 1, count).shard(index % 2 ? files : files.toReversed()),
      ),
    );
    expect(parts.flatMap(names).toSorted()).toEqual(names(files).toSorted());
  });

  it.each([3, 4])("take about the same time, with %i parts", async (count) => {
    const time = (list: readonly string[]) =>
      list.reduce((sum, name) => sum + secondsOf("tests", name), 0);
    const parts = await Promise.all(
      Array.from({ length: count }, (_, index) => job(index + 1, count).shard(files)),
    );
    const sums = parts.map((part) => time(names(part)));
    expect(Math.max(...sums) - Math.min(...sums)).toBeLessThan(time(slow) / 20);
  });

  it.each(["true", ""])(
    "start with their slowest files, as a job without parts does, with CI=%j",
    async (ci) => {
      onTestFinished(() => void vi.unstubAllEnvs());
      vi.stubEnv("CI", ci);
      const seconds = names(await job().sort(files.toReversed())).map((name) =>
        secondsOf("tests", name),
      );
      expect(seconds).toEqual(seconds.toSorted((a, b) => b - a));
    },
  );

  it("start with a file that failed in the last run", async () => {
    const quick = files.at(-1)!;
    const sorted = await job(undefined, undefined, quick).sort(files);
    expect(names(sorted)[0]).toBe(names([quick])[0]);
    expect(names(sorted)[1]).toBe(names(await job().sort(files))[0]);
  });

  it("hold a test that runs the creator only through a helper of the tests", () => {
    const parts = config.test?.projects as { test: { name: string; include: string[] } }[];
    const include = (name: string) => parts.find(({ test }) => test.name === name)!.test.include;
    // It imports checked-jobs.ts, and only that file names the creator.
    expect(include("creator")).toContain("tests/timer-checks.test.ts");
    // A helper is no test.
    expect(include("creator")).not.toContain("tests/checked-jobs.ts");
  });

  it("follow the times of files that exist, in the test configuration", () => {
    expect(config.test?.sequence?.sequencer).toBe(ByTime);
    expect(readdirSync(import.meta.dirname)).toEqual(
      expect.arrayContaining(slow.map((name) => name + ".test.ts")),
    );
  });
});

describe("the parts of the examples and shapes", () => {
  it("take about the same time, with two items at once in each", () => {
    const cwd = resolve(import.meta.dirname, "../..");
    const { scripts } = JSON.parse(readFileSync(resolve(cwd, "package.json"), "utf8")) as {
      scripts: Record<string, string>;
    };
    const jobs = scripts["verify:examples"]!.split(" && ").map((step) => {
      const rows = [0, 0];
      const list = execSync(`${scripts[step.replace("npm run ", "")]!} --list`, {
        cwd,
        encoding: "utf8",
      });
      for (const name of list.split("\n").filter(Boolean))
        rows[rows.indexOf(Math.min(...rows))]! += secondsOf("projects", name);
      return rows;
    });
    const rows = jobs.flat();
    const share = rows.reduce((sum, one) => sum + one) / rows.length;
    // One project does not go into two rows.
    const slowest = Math.max(...Object.values(times.projects));
    expect(Math.max(...rows)).toBeLessThanOrEqual(Math.max(share * 1.1, slowest));
  });
});
