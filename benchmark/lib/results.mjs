// Turn per-run records into the results table: pass rates with their spread, cost, time and
// defects per condition, paired comparisons of conditions on the same tasks, and the tasks whose
// outcome changed between repeats.
//
// A run record is { task, condition, repeat, status, agent, tests }. Runs with status `outage` or
// `harness-error` are not scored. With `--repeat N`, every (task, condition) has up to N scored
// runs; the task is the unit of analysis, because repeats of one task are not independent.

const median = (values) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
};
const mean = (values) =>
  values.length
    ? values.reduce((sum, value) => sum + value, 0) / values.length
    : null;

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

/** Wilson score interval for k successes in n independent trials. */
export function wilson(k, n, z = 1.959964) {
  if (!n) return null;
  const p = k / n;
  const z2 = z * z;
  const centre = (p + z2 / (2 * n)) / (1 + z2 / n);
  const half =
    (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / (1 + z2 / n);
  return [Math.max(0, centre - half), Math.min(1, centre + half)];
}

/** Small seeded generator (mulberry32), so intervals are the same on every render. */
function random(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const quantile = (sorted, q) => {
  const position = (sorted.length - 1) * q;
  const low = Math.floor(position);
  const high = Math.ceil(position);
  return sorted[low] + (sorted[high] - sorted[low]) * (position - low);
};

/** Percentile bootstrap 95% interval for the mean of `values`, resampling the values (tasks). */
export function bootstrapMean(values, { resamples = 4000, seed = 1 } = {}) {
  if (!values.length) return null;
  const next = random(seed);
  const means = new Array(resamples);
  for (let r = 0; r < resamples; r++) {
    let sum = 0;
    for (let i = 0; i < values.length; i++)
      sum += values[Math.floor(next() * values.length)];
    means[r] = sum / values.length;
  }
  means.sort((a, b) => a - b);
  return [quantile(means, 0.025), quantile(means, 0.975)];
}

/**
 * Two-sided paired permutation (sign-flip) test that the mean of `differences` is zero. Exact
 * over every sign assignment up to 20 non-zero differences, Monte Carlo beyond. With one run
 * per task the differences are -1, 0 or 1 and this is the exact sign test.
 */
export function permutationTest(
  differences,
  { samples = 20000, seed = 1 } = {},
) {
  const values = differences.filter((value) => Math.abs(value) > 1e-12);
  if (!values.length) return 1;
  const observed = Math.abs(values.reduce((sum, value) => sum + value, 0));
  const atLeast = (total) => Math.abs(total) >= observed - 1e-9;
  if (values.length <= 20) {
    let hits = 0;
    const count = 2 ** values.length;
    for (let mask = 0; mask < count; mask++) {
      let total = 0;
      for (let i = 0; i < values.length; i++)
        total += mask & (1 << i) ? -values[i] : values[i];
      if (atLeast(total)) hits++;
    }
    return hits / count;
  }
  const next = random(seed);
  let hits = 0;
  for (let s = 0; s < samples; s++) {
    let total = 0;
    for (const value of values) total += next() < 0.5 ? -value : value;
    if (atLeast(total)) hits++;
  }
  return (hits + 1) / (samples + 1);
}

const scoredRun = (run) =>
  run && run.status !== "outage" && run.status !== "harness-error";

/** Per (task, condition): scored runs, passes, pass fraction and whether a majority passed. */
function taskOutcomes(runs) {
  const table = new Map();
  for (const run of runs) {
    const key = `${run.task}\u0000${run.condition}`;
    if (!table.has(key)) table.set(key, []);
    table.get(key).push(run);
  }
  return [...table.values()].map((group) => {
    const scored = group.filter(scoredRun);
    const passed = scored.filter((run) => run.status === "passed");
    return {
      task: group[0].task,
      condition: group[0].condition,
      runs: group.length,
      scored: scored.length,
      passed: passed.length,
      fraction: scored.length ? passed.length / scored.length : null,
      majority: scored.length ? passed.length > scored.length / 2 : null,
      flipped: passed.length > 0 && passed.length < scored.length,
      statuses: [...group]
        .sort((a, b) => (a.repeat ?? 1) - (b.repeat ?? 1))
        .map((run) => run.status),
      passedMs: passed.map((run) => run.agent?.ms).filter(Number.isFinite),
    };
  });
}

/** The comparisons to report when both conditions ran, as [a, b] for "a − b". */
const COMPARISONS = [
  ["platform", "raw"],
  ["platform", "raw-twin"],
  ["raw-twin", "raw"],
];

function compare(a, b, outcomes) {
  const find = (task, condition) =>
    outcomes.find((item) => item.task === task && item.condition === condition);
  const tasks = [...new Set(outcomes.map((item) => item.task))];
  const counts = { both: 0, aOnly: 0, bOnly: 0, neither: 0, excluded: 0 };
  const differences = [];
  const ratios = [];
  for (const task of tasks) {
    const left = find(task, a);
    const right = find(task, b);
    if (!left?.scored || !right?.scored) {
      counts.excluded++;
      continue;
    }
    differences.push(left.fraction - right.fraction);
    counts[
      left.majority && right.majority
        ? "both"
        : left.majority
          ? "aOnly"
          : right.majority
            ? "bOnly"
            : "neither"
    ]++;
    const leftMs = median(left.passedMs);
    const rightMs = median(right.passedMs);
    if (leftMs && rightMs) ratios.push(rightMs / leftMs);
  }
  const n = differences.length;
  const interval = bootstrapMean(differences);
  return {
    a,
    b,
    ...counts,
    pairs: n,
    meanDifferencePoints: n ? mean(differences) * 100 : null,
    ci95Points: interval && interval.map((value) => value * 100),
    permutationP: permutationTest(differences),
    pointsPerTask: n ? 100 / n : null,
    majorityDifferencePoints: n
      ? ((counts.aOnly - counts.bOnly) / n) * 100
      : null,
    signTestP: signTest(counts.aOnly, counts.bOnly),
    medianTimeRatio: median(ratios),
  };
}

/** How the project's own `npm run verify` ended. A dash: nothing was graded, or an earlier runner did not measure it. */
function ownVerify(run) {
  if (!run.verify) return "–";
  if (!run.verify.length) return "none";
  const bad = run.verify.find((item) => item.timedOut || item.exitCode !== 0);
  if (!bad) return "passed";
  const end = bad.timedOut ? "timed out" : "failed";
  return bad.lastScript ? `${end} at \`${bad.lastScript}\`` : end;
}

export function summarize(runs, conditions) {
  const outcomes = taskOutcomes(runs);
  const byCondition = {};
  for (const condition of conditions) {
    const mine = runs.filter((run) => run.condition === condition);
    const scored = mine.filter(scoredRun);
    const passed = scored.filter((run) => run.status === "passed");
    const verified = (end) =>
      passed.filter((run) => ownVerify(run) === end).length;
    const perTask = outcomes.filter(
      (item) => item.condition === condition && item.scored,
    );
    const fractions = perTask.map((item) => item.fraction);
    const costs = mine
      .map((run) => run.agent?.costUsd)
      .filter((value) => typeof value === "number");
    const costUsd = costs.reduce((sum, value) => sum + value, 0);
    const defects = {};
    for (const run of scored)
      for (const test of run.tests) {
        if (test.passed) continue;
        const category = test.category ?? "other";
        defects[category] = (defects[category] ?? 0) + 1;
      }
    const tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    for (const run of mine)
      for (const key of Object.keys(tokens))
        tokens[key] += run.agent?.tokens?.[key] ?? 0;
    byCondition[condition] = {
      runs: mine.length,
      scored: scored.length,
      passed: passed.length,
      passRate: scored.length ? passed.length / scored.length : null,
      wilson95: wilson(passed.length, scored.length),
      tasks: perTask.length,
      taskPassRate: mean(fractions),
      taskBootstrap95: bootstrapMean(fractions),
      tasksAlwaysPassed: perTask.filter((item) => item.fraction === 1).length,
      tasksNeverPassed: perTask.filter((item) => item.fraction === 0).length,
      flips: perTask.filter((item) => item.flipped).length,
      outages: mine.filter((run) => run.status === "outage").length,
      timeouts: mine.filter((run) => run.status === "timeout").length,
      harnessErrors: mine.filter((run) => run.status === "harness-error")
        .length,
      ownVerify: {
        passed: verified("passed"),
        none: verified("none"),
        unmeasured: verified("–"),
      },
      hiddenTests: scored.reduce((sum, run) => sum + run.tests.length, 0),
      hiddenTestsPassed: scored.reduce(
        (sum, run) => sum + run.tests.filter((test) => test.passed).length,
        0,
      ),
      costUsd,
      costPerPass: passed.length ? costUsd / passed.length : null,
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
  const comparisons = COMPARISONS.filter(
    ([a, b]) => conditions.includes(a) && conditions.includes(b),
  ).map(([a, b]) => compare(a, b, outcomes));
  const main = comparisons.find(
    (item) => item.a === "platform" && item.b === "raw",
  );
  // `paired` keeps the field names of earlier results.json files (platform − raw).
  const paired = main
    ? {
        ...main,
        platformOnly: main.aOnly,
        rawOnly: main.bOnly,
        differencePoints: main.majorityDifferencePoints,
        medianRawOverPlatformTime: main.medianTimeRatio,
      }
    : null;
  const flips = outcomes
    .filter((item) => item.flipped && conditions.includes(item.condition))
    .map(({ task, condition, passed, scored, statuses }) => ({
      task,
      condition,
      passed,
      scored,
      statuses,
    }));
  const repeats = Math.max(
    1,
    ...runs.map((run) => run.repeat ?? 1).filter(Number.isFinite),
  );
  return {
    repeats,
    byCondition,
    perTask: outcomes
      .filter((item) => conditions.includes(item.condition))
      .map(({ task, condition, passed, scored, fraction }) => ({
        task,
        condition,
        passed,
        scored,
        fraction,
      })),
    comparisons,
    paired,
    flips,
  };
}

const pct = (value) =>
  value === null || value === undefined
    ? "n/a"
    : `${(value * 100).toFixed(0)}%`;
const num = (value, digits = 2) =>
  value === null || value === undefined || Number.isNaN(value)
    ? "n/a"
    : Number(value).toFixed(digits);
const range = (interval, format) =>
  interval ? `${format(interval[0])}–${format(interval[1])}` : "n/a";
const signed = (value) =>
  value === null || value === undefined
    ? "n/a"
    : `${value >= 0 ? "+" : ""}${value.toFixed(1)}`;

/** A question that the twin refused. Its reason masks a value of the request as <value>, which Markdown would hide. */
function gapText({ operation, parameter, reason }) {
  const asked = operation && operation + (parameter ? ` (${parameter})` : "");
  return [asked, reason].filter(Boolean).join(": ").replaceAll("<", "\\<");
}

export function renderMarkdown(meta, summary, runs) {
  const conditions = Object.keys(summary.byCondition);
  const repeats = summary.repeats ?? 1;
  const label = (run) =>
    `${run.task} [${run.condition}${repeats > 1 ? ` #${run.repeat}` : ""}]`;
  const lines = [
    `# Agent benchmark results ${meta.runId}`,
    "",
    `Agent: \`${meta.agent}\`. Time cap ${meta.timeoutMinutes} min, turn cap ${meta.maxTurns}. Isolation: ${meta.sandbox}.`,
    `Toolkit built from: ${meta.toolkit}.`,
    `Tasks (${meta.tasks.length}): ${meta.tasks.join(", ")}.`,
    `Conditions: ${conditions.join(", ")}. Repeats per task and condition: ${repeats}.`,
    "",
    "## Baselines",
    "",
    "| Condition | Passing runs | Pass rate (runs) | Wilson 95% (runs) | Task mean pass rate | Task bootstrap 95% | Tasks always / never passed | Tasks that flipped | Hidden tests passed | Outages | Harness errors | Timeouts | Cost (USD) | Cost per pass | Median minutes | Median minutes (passes) | Output tokens |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...conditions.map((condition) => {
      const s = summary.byCondition[condition];
      return `| ${condition} | ${s.passed}/${s.scored} | ${pct(s.passRate)} | ${range(s.wilson95, pct)} | ${pct(s.taskPassRate)} | ${range(s.taskBootstrap95, pct)} | ${s.tasksAlwaysPassed ?? "n/a"} / ${s.tasksNeverPassed ?? "n/a"} of ${s.tasks ?? "n/a"} | ${s.flips ?? 0} | ${s.hiddenTestsPassed}/${s.hiddenTests} | ${s.outages} | ${s.harnessErrors} | ${s.timeouts} | ${num(s.costUsd)} | ${num(s.costPerPass)} | ${num(s.medianMinutes, 1)} | ${num(s.medianMinutesPassed, 1)} | ${s.tokens.output} |`;
    }),
    "",
    "Outages (service errors) and harness errors are excluded from pass rates and reported separately.",
    "The task mean pass rate averages each task's pass fraction over its scored repeats; its 95% interval",
    "is a percentile bootstrap over tasks (4000 resamples, fixed seed). The Wilson interval treats every",
    "run as independent, which understates the spread when tasks repeat.",
    "",
    "## Own verify of the right projects",
    "",
    ...conditions.map((condition) => {
      const { passed, ownVerify: own } = summary.byCondition[condition];
      const rest = [
        own.none && `${own.none} ${own.none === 1 ? "has" : "have"} none`,
        own.unmeasured && `${own.unmeasured} not measured`,
      ].filter(Boolean);
      return `- ${condition}: ${own.passed} of ${passed} right projects pass their own \`verify\`${rest.map((text) => `; ${text}`).join("")}.`;
    }),
    "",
  ];
  if (repeats > 1) {
    const tasks = [
      ...new Set((summary.perTask ?? []).map((item) => item.task)),
    ];
    lines.push(
      "## Pass fraction per task",
      "",
      "| Task | " + conditions.join(" | ") + " |",
      "| --- | " + conditions.map(() => "---").join(" | ") + " |",
      ...tasks.map(
        (task) =>
          `| ${task} | ${conditions
            .map((condition) => {
              const item = summary.perTask.find(
                (row) => row.task === task && row.condition === condition,
              );
              return item ? `${item.passed}/${item.scored}` : "–";
            })
            .join(" | ")} |`,
      ),
      "",
    );
  }
  lines.push(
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
  );
  for (const c of summary.comparisons ?? []) {
    lines.push(
      `## Paired comparison: ${c.a} − ${c.b} (same tasks)`,
      "",
      `Tasks compared: ${c.pairs} (excluded, no scored run in one condition: ${c.excluded}).`,
      `Mean per-task pass-rate difference: ${signed(c.meanDifferencePoints)} points, 95% interval ${range(c.ci95Points, (v) => signed(v))} (bootstrap over tasks); one task moves it by up to ${num(c.pointsPerTask, 1)} points. Paired permutation test over tasks (sign flips of the per-task differences): p = ${num(c.permutationP, 3)}.`,
      `On per-task majority outcome${repeats > 1 ? " (a task passes when more than half its scored repeats pass)" : ""}: both pass ${c.both}, ${c.a} only ${c.aOnly}, ${c.b} only ${c.bOnly}, neither ${c.neither}; exact sign test on the discordant tasks: p = ${num(c.signTestP, 3)}.`,
      `Median ${c.b}/${c.a} agent time on tasks both passed: ${num(c.medianTimeRatio)}× (no speed claim from failed builds).`,
      "",
    );
  }
  if (repeats > 1) {
    lines.push("## Run-to-run flips", "");
    if (summary.flips?.length)
      lines.push(
        "Tasks whose outcome differed between repeats of the same condition:",
        "",
        "| Task | Condition | Passed | Statuses by repeat |",
        "| --- | --- | --- | --- |",
        ...summary.flips.map(
          (flip) =>
            `| ${flip.task} | ${flip.condition} | ${flip.passed}/${flip.scored} | ${flip.statuses.join(", ")} |`,
        ),
        "",
      );
    else lines.push("No task changed outcome between repeats.", "");
  }
  const harness = runs.filter((run) => run.status === "harness-error");
  if (harness.length)
    lines.push(
      "## Harness errors",
      "",
      "A hidden test's own setup was refused by the twin: a benchmark defect, not the agent's.",
      "",
      ...harness.map(
        (run) =>
          `- ${label(run)}: ${run.tests
            .filter((test) => test.category === "harness")
            .map(
              (test) => `${test.name}: ${String(test.message).split("\n")[0]}`,
            )
            .join("; ")}`,
      ),
      "",
    );
  const gaps = runs.filter((run) => run.emulatorGaps?.length);
  if (gaps.length)
    lines.push(
      "## Emulator gaps",
      "",
      "The local Clockify has no recorded answer to these requests and refused them with 501. A run that met such a",
      "gap can fail without a fault of the agent.",
      "",
      ...gaps.map(
        (run) => `- ${label(run)}: ${run.emulatorGaps.map(gapText).join(" ")}`,
      ),
      "",
    );
  lines.push(
    "## Runs",
    "",
    "| Task | Condition | Repeat | Status | Hidden tests | Own verify | Cost (USD) | Minutes | Turns | Failing categories |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  );
  for (const run of runs)
    lines.push(
      `| ${run.task} | ${run.condition} | ${run.repeat ?? 1} | ${run.status}${run.emulatorGaps?.length ? ", met an emulator gap" : ""} | ${run.tests.filter((test) => test.passed).length}/${run.tests.length} | ${ownVerify(run)} | ${num(run.agent?.costUsd)} | ${num(run.agent?.ms / 60000, 1)} | ${run.agent?.turns ?? "n/a"} | ${[...new Set(run.tests.filter((test) => !test.passed).map((test) => test.category))].join(", ")} |`,
    );
  return lines.join("\n") + "\n";
}
