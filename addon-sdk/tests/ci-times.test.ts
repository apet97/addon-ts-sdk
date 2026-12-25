import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";

const script = resolve(import.meta.dirname, "../../scripts/ci-times.mjs");

/** Run the command beside a table, with a stand-in for the GitHub CLI that has the logs of these runs. */
function run(logs: Record<string, string>, ...args: string[]) {
  const root = mkdtempSync(join(tmpdir(), "ci-times-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "logs"));
  for (const [name, log] of Object.entries(logs)) writeFileSync(join(root, "logs", name), log);
  // A run that has not ended has no log, and the real command then ends with 1 too.
  writeFileSync(
    join(root, "gh"),
    `#!/bin/sh\n[ "$1 $2 $4" = "run view --log" ] && exec cat "${root}/logs/$3"\nexit 1\n`,
    { mode: 0o755 },
  );
  const table = join(root, "ci-times.json");
  const old = { tests: { gone: 40, twin: 1 }, projects: { "an-example": 1, old: 1 } };
  writeFileSync(table, JSON.stringify(old));
  copyFileSync(script, join(root, "ci-times.mjs"));
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    [join(root, "ci-times.mjs"), ...args],
    { encoding: "utf8", env: { ...process.env, PATH: root + delimiter + process.env.PATH } },
  );
  const times: unknown = JSON.parse(readFileSync(table, "utf8"));
  return { status, stdout, stderr, times, old };
}

const line = (job: string, text: string) =>
  `${job}\tVerify\t2026-12-22T11:07:08.3074240Z ${text}\n`;
const file = (name: string, tests: string, ms: number) =>
  ` \u001b[32m✓\u001b[39m \u001b[30m\u001b[46m creator \u001b[49m\u001b[39m tests/${name}.test.ts \u001b[2m(\u001b[22m\u001b[2m${tests}\u001b[22m\u001b[2m)\u001b[22m\u001b[33m ${ms}\u001b[2mms\u001b[22m\u001b[39m`;
const first =
  line("test:creator:1 (Node 24.x)", file("twin", "23 tests", 36_591)) +
  line("test:creator:2 (Node 22.13.0)", file("twin", "23 tests", 43_409)) +
  line("test:creator:2 (Node 22.13.0)", file("quick", "2 tests", 900)) +
  line("ci:sdk (Node 24.x)", file("a-kit-test", "2 tests", 90_000)) +
  line("verify:examples:1 (Node 24.x)", "Times: an-example 57 s, a-second 39 s") +
  line("verify:examples:3 (Node 24.x)", "Times: shapes/import 53 s, an-example 1/2 40 s");
const second =
  line("test:creator:1 (Node 24.x)", file("twin", "23 tests | 1 failed", 70_000)) +
  line("verify:examples:2 (Node 24.x)", "Times: an-example 63 s, a-second 41 s");

describe("the table of times", () => {
  it("gets the mean of all jobs in the given CI runs", () => {
    const { status, stdout, times } = run({ 11: first, 12: second }, "11", "12");
    expect(status).toBe(0);
    expect(times).toEqual({
      tests: { "a-kit-test": 90, twin: 50 },
      projects: {
        "a-second": 40,
        "an-example": 63,
        "shapes/import": 53,
      },
    });
    // A test that ends at its first failure, or at a time limit, takes another time.
    expect(stdout).toContain("twin failed in run 12: its time can be wrong.");
    expect(stdout).toContain("The table no longer has gone, old.");
  });

  it("leaves out the times of an example from before it had these pieces", () => {
    const { times } = run({ 11: first, 12: second }, "12", "11");
    expect(times).toMatchObject({
      projects: { "an-example": 57, "an-example 1/2": 40, "a-second": 40 },
    });
  });

  it("takes the CPU time of a file that shows it, also when another run showed only how long it took", () => {
    const cpu = (seconds: number) =>
      line("test:creator:1 (Node 24.x)", `CPU time of tests/twin.test.ts: ${seconds} s`);
    // Beside three other files, a file takes longer than its own work. A file that starts four processes takes shorter.
    const { times } = run(
      { 11: first, 12: second + cpu(300), 13: first + cpu(320) },
      "11",
      "12",
      "13",
    );
    expect(times).toMatchObject({ tests: { "a-kit-test": 90, twin: 310 } });
  });

  it("stays as it is when a run has no log or the runs show no times for projects", () => {
    const third = line("ci:sdk (Node 24.x)", file("a-kit-test", "2 tests", 90_000));
    for (const args of [["11", "13"], ["14"], [], ["11; echo"]]) {
      const { status, times, old } = run({ 11: first, 14: third }, ...args);
      expect(status, args.join(" ")).not.toBe(0);
      expect(times).toEqual(old);
    }
  });
});
