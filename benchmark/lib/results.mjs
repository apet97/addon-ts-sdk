// Turn per-run records into the results table: pass rates, cost, time and defects per condition,
// and a paired comparison of the two conditions on the same tasks.

const median = (values) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
};

/** Two-sided exact sign test on the discordant pairs (McNemar's exact test). */
export function signTest(a, b) {
  const n = a + b;
  if (!n) return 1;
  const k = Math.min(a, b);
  let tail = 0;
  for (let i = 0; i <= k; i++) {
    let c = 1;
    for (let j = 0; j < i; j++) c = (c * (n - j)) / (j + 1);
    tail += c / 2 ** n;
  }
  return Math.min(1, 2 * tail);
}

export function summarize(runs, conditions) {
  const byCondition = {};
  for (const condition of conditions) {
    const mine = runs.filter((run) => run.condition === condition);
    const scored = mine.filter(
      (run) => run.status !== "outage" && run.status !== "harness-error",
    );
    const passed = scored.filter((run) => run.status === "passed");
    const costs = mine
      .map((run) => run.agent?.costUsd)
      .filter((value) => typeof value === "number");
    const defects = {};
    for (const run of scored)
      for (const test of run.tests.filter((item) => !item.passed))
        defects[test.category ?? "other"] =
          (defects[test.category ?? "other"] ?? 0) + 1;
    const tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    for (const run of mine)
      for (const key of Object.keys(tokens))
        tokens[key] += run.agent?.tokens?.[key] ?? 0;
    byCondition[condition] = {
      runs: mine.length,
      scored: scored.length,
      passed: passed.length,
      passRate: scored.length ? passed.length / scored.length : null,
      outages: mine.filter((run) => run.status === "outage").length,
      timeouts: mine.filter((run) => run.status === "timeout").length,
      harnessErrors: mine.filter((run) => run.status === "harness-error")
        .length,
      hiddenTests: scored.reduce((sum, run) => sum + run.tests.length, 0),
      hiddenTestsPassed: scored.reduce(
        (sum, run) => sum + run.tests.filter((test) => test.passed).length,
        0,
      ),
      costUsd: costs.reduce((sum, value) => sum + value, 0),
      costPerPass: passed.length
        ? costs.reduce((sum, value) => sum + value, 0) / passed.length
        : null,
      tokens,
      medianMinutes: median(
        mine.map((run) => run.agent?.ms / 60000).filter(Number.isFinite),
      ),
      medianMinutesPassed: median(
        passed.map((run) => run.agent?.ms / 60000).filter(Number.isFinite),
      ),
      defects,
    };
  }
  let paired = null;
  if (conditions.includes("platform") && conditions.includes("raw")) {
    const tasks = [...new Set(runs.map((run) => run.task))];
    const counts = {
      both: 0,
      platformOnly: 0,
      rawOnly: 0,
      neither: 0,
      excluded: 0,
    };
    const speedups = [];
    for (const task of tasks) {
      const p = runs.find(
        (run) => run.task === task && run.condition === "platform",
      );
      const r = runs.find(
        (run) => run.task === task && run.condition === "raw",
      );
      const valid = (run) =>
        run && run.status !== "outage" && run.status !== "harness-error";
      if (!valid(p) || !valid(r)) {
        counts.excluded++;
        continue;
      }
      const pp = p.status === "passed";
      const rp = r.status === "passed";
      counts[
        pp && rp ? "both" : pp ? "platformOnly" : rp ? "rawOnly" : "neither"
      ]++;
      if (pp && rp && p.agent?.ms && r.agent?.ms)
        speedups.push(r.agent.ms / p.agent.ms);
    }
    const n =
      counts.both + counts.platformOnly + counts.rawOnly + counts.neither;
    paired = {
      ...counts,
      pairs: n,
      differencePoints: n
        ? ((counts.platformOnly - counts.rawOnly) / n) * 100
        : null,
      pointsPerTask: n ? 100 / n : null,
      signTestP: signTest(counts.platformOnly, counts.rawOnly),
      medianRawOverPlatformTime: median(speedups),
    };
  }
  return { byCondition, paired };
}

const pct = (value) =>
  value === null ? "n/a" : `${(value * 100).toFixed(0)}%`;
const num = (value, digits = 2) =>
  value === null || value === undefined ? "n/a" : Number(value).toFixed(digits);

export function renderMarkdown(meta, summary, runs) {
  const conditions = Object.keys(summary.byCondition);
  const lines = [
    `# Agent benchmark results ${meta.runId}`,
    "",
    `Agent: \`${meta.agent}\`. Time cap ${meta.timeoutMinutes} min, turn cap ${meta.maxTurns}. Isolation: ${meta.sandbox}.`,
    `Tasks (${meta.tasks.length}): ${meta.tasks.join(", ")}.`,
    "",
    "## Baselines",
    "",
    "| Condition | Passing add-ons | Pass rate | Hidden tests passed | Outages | Timeouts | Cost (USD) | Cost per pass | Median minutes | Median minutes (passes) | Output tokens |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...conditions.map((condition) => {
      const s = summary.byCondition[condition];
      return `| ${condition} | ${s.passed}/${s.scored} | ${pct(s.passRate)} | ${s.hiddenTestsPassed}/${s.hiddenTests} | ${s.outages} | ${s.timeouts} | ${num(s.costUsd)} | ${num(s.costPerPass)} | ${num(s.medianMinutes, 1)} | ${num(s.medianMinutesPassed, 1)} | ${s.tokens.output} |`;
    }),
    "",
    "Outages (service errors) and harness errors are excluded from pass rates and reported separately.",
    "",
    "## Defects caught (failing hidden tests by category)",
    "",
    "| Category | " + conditions.join(" | ") + " |",
    "| --- | " + conditions.map(() => "---").join(" | ") + " |",
    ...[
      ...new Set(
        conditions.flatMap((condition) =>
          Object.keys(summary.byCondition[condition].defects),
        ),
      ),
    ]
      .sort()
      .map(
        (category) =>
          `| ${category} | ${conditions.map((condition) => summary.byCondition[condition].defects[category] ?? 0).join(" | ")} |`,
      ),
    "",
  ];
  if (summary.paired) {
    const p = summary.paired;
    lines.push(
      "## Paired comparison (same task, both conditions)",
      "",
      `Pairs: ${p.pairs} (excluded for outages or harness errors: ${p.excluded}). Both pass ${p.both}, platform only ${p.platformOnly}, raw only ${p.rawOnly}, neither ${p.neither}.`,
      `Pass-rate difference (platform − raw): ${num(p.differencePoints, 1)} points; one task moves it by ${num(p.pointsPerTask, 1)} points. Exact sign test on discordant pairs: p = ${num(p.signTestP, 3)}.`,
      `Median raw/platform agent time on tasks both passed: ${num(p.medianRawOverPlatformTime)}× (no speed claim from failed builds).`,
      "",
    );
  }
  lines.push(
    "## Runs",
    "",
    "| Task | Condition | Status | Hidden tests | Cost (USD) | Minutes | Turns | Failing categories |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
  );
  for (const run of runs)
    lines.push(
      `| ${run.task} | ${run.condition} | ${run.status} | ${run.tests.filter((test) => test.passed).length}/${run.tests.length} | ${num(run.agent?.costUsd)} | ${num(run.agent?.ms / 60000, 1)} | ${run.agent?.turns ?? "n/a"} | ${[...new Set(run.tests.filter((test) => !test.passed).map((test) => test.category))].join(", ")} |`,
    );
  return lines.join("\n") + "\n";
}
