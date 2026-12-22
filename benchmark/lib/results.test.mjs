import assert from "node:assert/strict";
import { test } from "node:test";
import {
  bootstrapMean,
  permutationTest,
  renderMarkdown,
  signTest,
  summarize,
  wilson,
} from "./results.mjs";

const run = (task, condition, repeat, status, ms = 60_000) => ({
  task,
  condition,
  repeat,
  status,
  categories: [],
  agent: { ms, costUsd: 0.1, tokens: { output: 10 } },
  tests: [
    status === "passed"
      ? { name: "t", passed: true }
      : status === "harness-error"
        ? {
            name: "t",
            passed: false,
            category: "harness",
            message: "[harness] 501",
          }
        : { name: "t", passed: false, category: "write" },
  ],
});

test("wilson matches the textbook interval and is empty without trials", () => {
  const [low, high] = wilson(8, 10);
  assert.ok(Math.abs(low - 0.4902) < 1e-3 && Math.abs(high - 0.9433) < 1e-3);
  assert.equal(wilson(0, 0), null);
});

test("the permutation test equals the exact sign test on ±1 differences", () => {
  const differences = [1, 1, 1, 1, 1, 1, 0, 0, -1];
  assert.ok(Math.abs(permutationTest(differences) - signTest(6, 1)) < 1e-12);
  assert.equal(permutationTest([0, 0]), 1);
});

test("the bootstrap interval is deterministic and brackets the mean", () => {
  const values = [1, 0.5, 0, 1, 1, 0.5];
  const first = bootstrapMean(values);
  assert.deepEqual(first, bootstrapMean(values));
  assert.ok(first[0] <= 2 / 3 && 2 / 3 <= first[1]);
  assert.deepEqual(bootstrapMean([1, 1, 1]), [1, 1]);
});

test("repeats give per-task fractions, majorities, flips and paired comparisons", () => {
  const runs = [
    run("t1", "platform", 1, "passed"),
    run("t1", "platform", 2, "passed"),
    run("t1", "platform", 3, "failed"),
    run("t1", "raw", 1, "failed"),
    run("t1", "raw", 2, "failed"),
    run("t1", "raw", 3, "outage"),
    run("t2", "platform", 1, "passed"),
    run("t2", "platform", 2, "passed"),
    run("t2", "platform", 3, "passed"),
    run("t2", "raw", 1, "passed", 120_000),
    run("t2", "raw", 2, "failed"),
    run("t2", "raw", 3, "passed", 120_000),
    run("t3", "platform", 1, "harness-error"),
    run("t3", "raw", 1, "failed"),
  ];
  const summary = summarize(runs, ["platform", "raw"]);
  assert.equal(summary.repeats, 3);
  const platform = summary.byCondition.platform;
  assert.equal(platform.passed, 5);
  assert.equal(platform.scored, 6);
  assert.equal(platform.tasks, 2); // t3 has no scored platform run
  assert.ok(Math.abs(platform.taskPassRate - (2 / 3 + 1) / 2) < 1e-12);
  assert.equal(platform.flips, 1);
  assert.equal(summary.byCondition.raw.harnessErrors, 0);
  assert.equal(summary.byCondition.raw.outages, 1);

  const [comparison] = summary.comparisons;
  assert.equal(comparison.a, "platform");
  assert.equal(comparison.pairs, 2);
  assert.equal(comparison.excluded, 1);
  // t1: 2/3 vs 0/2; t2: 3/3 vs 2/3.
  assert.ok(
    Math.abs(comparison.meanDifferencePoints - ((2 / 3 + 1 / 3) / 2) * 100) <
      1e-9,
  );
  assert.equal(comparison.aOnly, 1); // t1 by majority
  assert.equal(comparison.both, 1); // t2
  assert.equal(comparison.medianTimeRatio, 2);
  assert.equal(summary.paired.platformOnly, 1);
  assert.deepEqual(
    summary.flips.map((flip) => `${flip.task}/${flip.condition}`).sort(),
    ["t1/platform", "t2/raw"],
  );

  const markdown = renderMarkdown(
    {
      runId: "x",
      agent: "a",
      timeoutMinutes: 1,
      maxTurns: 1,
      sandbox: "none",
      toolkit: "addon-ts-sdk abc1234, clockify-ts-sdk def5678",
      tasks: ["t1", "t2", "t3"],
    },
    summary,
    runs,
  );
  assert.match(
    markdown,
    /^Toolkit built from: addon-ts-sdk abc1234, clockify-ts-sdk def5678\.$/m,
  );
  assert.match(markdown, /## Run-to-run flips/);
  assert.match(
    markdown,
    /## Harness errors\n[\s\S]*t3 \[platform #1\]: t: \[harness\] 501/,
  );
  assert.match(markdown, /## Paired comparison: platform − raw/);
});

test("one run per task keeps the earlier paired numbers", () => {
  const runs = [
    run("t1", "platform", 1, "passed"),
    run("t1", "raw", 1, "failed"),
    run("t2", "platform", 1, "passed"),
    run("t2", "raw", 1, "passed"),
    run("t1", "raw-twin", 1, "passed"),
    run("t2", "raw-twin", 1, "failed"),
  ];
  const summary = summarize(runs, ["platform", "raw", "raw-twin"]);
  assert.equal(summary.paired.differencePoints, 50);
  assert.equal(summary.paired.meanDifferencePoints, 50);
  assert.equal(summary.paired.signTestP, 1);
  assert.deepEqual(
    summary.comparisons.map((item) => `${item.a}-${item.b}`),
    ["platform-raw", "platform-raw-twin", "raw-twin-raw"],
  );
  assert.equal(summary.flips.length, 0);
  assert.doesNotMatch(
    renderMarkdown(
      {
        runId: "x",
        agent: "a",
        timeoutMinutes: 1,
        maxTurns: 1,
        sandbox: "none",
        tasks: ["t1", "t2"],
      },
      summary,
      runs,
    ),
    /Run-to-run flips/,
  );
});

test("the table says how the own verify of each project ended, also when an earlier runner did not measure it", () => {
  const verified = (...ends) =>
    ends.map(([exitCode, lastScript, timedOut = false]) => ({
      project: "addon",
      exitCode,
      lastScript,
      timedOut,
    }));
  const cases = [
    ["passed", "passed", verified([0, "format:check"])],
    ["passed", "failed at `lint`", verified([0, "test"], [1, "lint"])],
    ["failed", "timed out at `test`", verified([null, "test", true])],
    ["failed", "failed", verified([1, null])],
    ["passed", "none", []],
    ["passed", "–", undefined],
  ];
  const runs = cases.map(([status, , verify], index) => ({
    ...run(`t${index}`, "platform", 1, status),
    verify,
  }));
  const markdown = renderMarkdown(
    { tasks: runs.map(({ task }) => task) },
    summarize(runs, ["platform"]),
    runs,
  );
  for (const [index, [status, cell]] of cases.entries())
    assert.ok(
      markdown.includes(
        `| t${index} | platform | 1 | ${status} | ${status === "passed" ? 1 : 0}/1 | ${cell} |`,
      ),
      cell,
    );
  assert.match(
    markdown,
    /^- platform: 1 of 4 right projects pass their own `verify`; 1 has none; 1 not measured\.$/m,
  );
  assert.doesNotMatch(markdown, /emulator gap/i);
});
