// How one run is scored: the agent's report from its CLI output, and the run's status from that
// report and the graded hidden tests. Kept apart from run.mjs so it can be tested without agents.
import { readFileSync } from "node:fs";

/**
 * Outage markers the CLI itself writes at the start of a stderr line. The agent's own words (its
 * final answer in `result`) are never read: tasks are about 429s and 501s, so an agent that
 * explains its retry logic must not turn a failed run into an excluded one.
 */
const CLI_STDERR_OUTAGE =
  /^(?:API Error|Error)\b:?.*(?:overloaded|\b529\b|\b5\d\d\b|rate.?limit|usage limit|ECONNRESET|ETIMEDOUT|ENOTFOUND|network error)/im;
/** Structured CLI fields that name a service failure (terminal_reason and subtype are enums). */
const STRUCTURED_OUTAGE =
  /api_error|overloaded|rate_limit|usage_limit|network/i;

/** The `claude -p --output-format json` result object, or undefined when stdout has none. */
function parseCliJson(stdout) {
  try {
    const text = String(stdout ?? "").trim();
    return JSON.parse(text.slice(text.indexOf("{")));
  } catch {
    return undefined;
  }
}

/** True when a failed agent run stopped on a service error rather than on its own work. */
export function isOutage(result, json) {
  const failed = result.code !== 0 || json?.is_error === true;
  if (!failed || result.timedOut) return false;
  const status = json?.api_error_status;
  if (typeof status === "number" && (status === 429 || status >= 500))
    return true;
  for (const field of [json?.terminal_reason, json?.subtype])
    if (typeof field === "string" && STRUCTURED_OUTAGE.test(field)) return true;
  return CLI_STDERR_OUTAGE.test(String(result.stderr ?? "").slice(-5000));
}

export function agentReport(result) {
  const json = parseCliJson(result.stdout);
  const usage = json?.usage ?? {};
  return {
    exitCode: result.code,
    timedOut: result.timedOut,
    ms: result.ms,
    costUsd:
      typeof json?.total_cost_usd === "number" ? json.total_cost_usd : null,
    turns: json?.num_turns ?? null,
    tokens: {
      input: usage.input_tokens ?? 0,
      output: usage.output_tokens ?? 0,
      cacheRead: usage.cache_read_input_tokens ?? 0,
      cacheWrite: usage.cache_creation_input_tokens ?? 0,
    },
    subtype: json?.subtype ?? null,
    apiErrorStatus:
      typeof json?.api_error_status === "number" ? json.api_error_status : null,
    isError: json?.is_error === true,
    outage: isOutage(result, json),
  };
}

/** The number of top-level `test(` calls a hidden test file declares. */
export function declaredTestCount(file) {
  return (readFileSync(file, "utf8").match(/^test\(/gm) ?? []).length;
}

/**
 * Grading problems that make a run fail even when every reported test passed: the grader was
 * killed at its time cap, or fewer (or more) tests reported than the file declares.
 */
export function gradingProblems(graded) {
  const problems = [];
  if (graded.timedOut) problems.push("grading timed out");
  if (
    typeof graded.declared === "number" &&
    graded.tests.length !== graded.declared
  )
    problems.push(
      `${graded.tests.length} of ${graded.declared} declared tests reported`,
    );
  return problems;
}

/** True only when the grader finished, reported every declared test, and all of them passed. */
export function allPassed(graded) {
  return (
    gradingProblems(graded).length === 0 &&
    graded.tests.length > 0 &&
    graded.tests.every((test) => test.passed)
  );
}

/** What the dry run says about a check. A check that nothing made counts neither as a pass nor as a failure. */
export const verdict = (check) => check.unchecked ?? (check.ok ? "ok" : "FAIL");

/**
 * The isolation check of a run without the sandbox. Only macOS has the sandbox, so another system cannot make this
 * check. On macOS it is required, and only --sandbox off leaves it out.
 */
export function withoutSandbox({ platform, off }) {
  if (platform !== "darwin") return { unchecked: "not checked on this system" };
  if (off) return { unchecked: "not checked with --sandbox off" };
  return { ok: false, detail: "this Mac has no sandbox-exec" };
}

/** The tests that failed before the add-on's behaviour was judged: it did not start, or the twin refused the test's own setup. */
export const unjudged = (graded) =>
  graded.tests.filter((test) => ["harness", "setup"].includes(test.category));

/** True only when the add-on ran, every declared test judged it, and at least one of them failed. */
export function failsOnBehaviour(graded) {
  return (
    gradingProblems(graded).length === 0 &&
    unjudged(graded).length === 0 &&
    graded.tests.some((test) => !test.passed)
  );
}

/**
 * Whether `npm run verify` passed in a reference solution: the command ended by itself with exit
 * code 0. The detail of a failure is the end of its output, where the failing step reports, without
 * the notices npm prints last.
 */
export function verifyCheck(result) {
  if (result.code === 0 && !result.timedOut) return { ok: true, detail: "" };
  const reason = result.timedOut
    ? "npm run verify timed out"
    : `npm run verify exited with code ${result.code}`;
  const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`
    .split("\n")
    .filter((line) => line.trim() && !line.startsWith("npm notice"))
    .join("\n")
    .slice(-600);
  return { ok: false, detail: `${reason}: ${output}` };
}

export function outcome(agent, graded) {
  if (agent?.outage) return "outage";
  if (agent?.timedOut) return "timeout";
  if (graded.tests.some((test) => test.category === "harness"))
    return "harness-error";
  return allPassed(graded) ? "passed" : "failed";
}
