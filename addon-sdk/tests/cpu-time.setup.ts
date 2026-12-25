import { readFileSync, writeSync } from "node:fs";
import { basename } from "node:path";
import { afterAll, expect } from "vitest";

// CI divides the test files that run the creator by this time (scripts/ci-times.mjs). How long a file takes says little: most
// of these files start processes, and the files beside it compete for the same cores. Linux counts in /proc what a
// process used and what the processes that it waited for used, in hundredths of a second. Each file has a process of its own.
if (process.env.CI && process.platform === "linux")
  afterAll(() => {
    const [, fields] = /^.*\) (.*)/s.exec(readFileSync("/proc/self/stat", "utf8"))!;
    const used = fields!.split(" ").slice(11, 15).map(Number);
    const seconds = Math.round(used.reduce((sum, one) => sum + one, 0) / 100);
    const file = basename(expect.getState().testPath!);
    writeSync(2, `\nCPU time of tests/${file}: ${seconds} s\n`);
  });
