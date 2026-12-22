import { readdirSync } from "node:fs";
import type { TestSpecification, Vitest } from "vitest/node";
import { describe, expect, it } from "vitest";
import config from "../vitest.config.mjs";
import { ByTime, seconds } from "./by-time.mjs";

const slow = Object.keys(seconds);
const project = { name: "creator", config: { sequence: { groupOrder: 0 }, isolate: true } };
const files = [...slow, "a-new-file", "another-new-file"].map(
  (name) => ({ moduleId: name + ".test.ts", project }) as TestSpecification,
);
const names = (list: readonly TestSpecification[]) =>
  list.map(({ moduleId }) => moduleId.replace(".test.ts", ""));

/** What Vitest asks in the job that runs this part. */
const job = (index: number, count: number) =>
  new ByTime({
    config: { root: "", shard: { index, count } },
    cache: { getFileTestResults: () => undefined, getFileStats: () => undefined },
  } as unknown as Vitest);

describe("the parts of the creator tests", () => {
  it.each([1, 2, 3, 4])("hold each file once, also a new one, with %i parts", async (count) => {
    const parts = await Promise.all(
      Array.from({ length: count }, (_, index) =>
        // Each job lists the files for itself, so another order must give the same parts.
        job(index + 1, count).shard(index % 2 ? files : files.toReversed()),
      ),
    );
    expect(parts.flatMap(names).toSorted()).toEqual(names(files).toSorted());
  });

  it("take about the same time, and start with their slowest file", async () => {
    const time = (list: readonly string[]) =>
      list.reduce((sum, name) => sum + (seconds[name] ?? 0), 0);
    const parts = await Promise.all([1, 2, 3].map((index) => job(index, 3).shard(files)));
    const times = parts.map((part) => time(names(part)));
    expect(Math.max(...times) - Math.min(...times)).toBeLessThan(time(slow) / 20);
    for (const part of parts) {
      const [first, ...rest] = names(await job(1, 3).sort(part.toReversed()));
      expect(seconds[first!]).toBe(Math.max(...[first!, ...rest].map((name) => time([name]))));
    }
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
