import assert from "node:assert/strict";
import { test } from "node:test";
import {
  agentReport,
  failsOnBehaviour,
  isOutage,
  outcome,
  verdict,
  verifyCheck,
  withoutSandbox,
} from "./outcome.mjs";

const cli = (fields) =>
  JSON.stringify({
    type: "result",
    subtype: "success",
    is_error: false,
    api_error_status: null,
    num_turns: 3,
    total_cost_usd: 0.1,
    result: "done",
    usage: { input_tokens: 1, output_tokens: 2 },
    ...fields,
  });
const finished = (
  stdout,
  { code = 1, stderr = "", timedOut = false } = {},
) => ({
  code,
  stdout,
  stderr,
  timedOut,
  ms: 1000,
});
const pass = { name: "t", passed: true };

test("an agent's own answer that mentions rate limits or 501 never makes an outage", () => {
  for (const result of [
    "I could not finish: the add-on retries on 429 rate limits but the API answers 501 for the report.",
    "API error 503 from Clockify; usage limit of the workspace reached. Overloaded twin, ECONNRESET.",
  ]) {
    const report = agentReport(
      finished(
        cli({ is_error: true, subtype: "error_during_execution", result }),
      ),
    );
    assert.equal(report.outage, false, result);
    assert.equal(
      outcome(report, { tests: [{ name: "t", passed: false }], declared: 1 }),
      "failed",
    );
  }
  // Also when the CLI exits non-zero with a clean JSON and the same words only in `result`.
  assert.equal(
    isOutage(
      finished(cli({ result: "rate limit hit (429); 501 from the API" })),
      {
        result: "rate limit hit (429); 501 from the API",
      },
    ),
    false,
  );
});

test("structured CLI fields and the CLI's stderr prefix still mark an outage", () => {
  assert.equal(
    agentReport(
      finished(cli({ is_error: true, api_error_status: 529, result: "x" })),
    ).outage,
    true,
  );
  assert.equal(
    agentReport(
      finished(cli({ is_error: true, api_error_status: 429, result: "x" })),
    ).outage,
    true,
  );
  assert.equal(
    agentReport(
      finished(cli({ is_error: true, api_error_status: 400, result: "x" })),
    ).outage,
    false,
  );
  assert.equal(
    agentReport(
      finished("", { stderr: 'API Error: 529 {"type":"overloaded_error"}\n' }),
    ).outage,
    true,
  );
  assert.equal(
    agentReport(
      finished("", { stderr: "warning: the agent said rate limit 429\n" }),
    ).outage,
    false,
  );
  // A successful run is never an outage, whatever stderr holds.
  assert.equal(
    agentReport(
      finished(cli({}), { code: 0, stderr: "API Error: 529 overloaded" }),
    ).outage,
    false,
  );
  // A timed-out agent is a timeout, not an outage.
  assert.equal(
    agentReport(
      finished("", { stderr: "API Error: 529 overloaded", timedOut: true }),
    ).outage,
    false,
  );
});

test("a grading timeout fails the run even when every reported test passed", () => {
  const agent = agentReport(finished(cli({}), { code: 0 }));
  assert.equal(
    outcome(agent, { tests: [pass, pass], declared: 2, timedOut: false }),
    "passed",
  );
  assert.equal(
    outcome(agent, { tests: [pass, pass], declared: 2, timedOut: true }),
    "failed",
  );
});

test("fewer reported tests than the file declares fail the run", () => {
  const agent = agentReport(finished(cli({}), { code: 0 }));
  assert.equal(outcome(agent, { tests: [pass], declared: 3 }), "failed");
  assert.equal(outcome(agent, { tests: [], declared: 0 }), "failed");
  assert.equal(
    outcome(agent, { tests: [pass, pass, pass], declared: 3 }),
    "passed",
  );
});

test("a solution passes its own verify only when the command ends by itself with exit code 0", () => {
  assert.deepEqual(verifyCheck(finished("ok", { code: 0 })), {
    ok: true,
    detail: "",
  });
  const failed = verifyCheck(
    finished("> format:check\n[warn] src/index.ts\n", {
      code: 1,
      stderr:
        "Code style issues found in the above file.\n" +
        "npm notice\nnpm notice New major version of npm available!\n".repeat(
          40,
        ),
    }),
  );
  assert.equal(failed.ok, false);
  assert.match(failed.detail, /exited with code 1/);
  assert.match(failed.detail, /\[warn\] src\/index\.ts/);
  assert.match(failed.detail, /Code style issues found/);
  // npm's own notices come last and say nothing about the failure.
  assert.doesNotMatch(failed.detail, /npm notice/);
  // The time cap ends the command, and npm then reports no exit code or 0 from a step that passed.
  const late = verifyCheck(finished("", { code: 0, timedOut: true }));
  assert.equal(late.ok, false);
  assert.match(late.detail, /timed out/);
  // A signal leaves no exit code.
  assert.equal(verifyCheck(finished("", { code: null })).ok, false);
});

test("a run without a sandbox fails the isolation check on macOS, and elsewhere says that nothing checked it", () => {
  const on = (platform, off = false) =>
    verdict(withoutSandbox({ platform, off }));
  assert.equal(on("darwin"), "FAIL");
  assert.equal(on("linux"), "not checked on this system");
  assert.equal(on("linux", true), "not checked on this system");
  // The person who turned the sandbox off gets no "ok" for it.
  assert.equal(on("darwin", true), "not checked with --sandbox off");
  assert.equal(verdict({ ok: true }), "ok");
  assert.equal(verdict({ ok: false }), "FAIL");
});

test("a wrong solution counts as failing only when it started and every test judged it", () => {
  const failed = (category) => ({ name: "u", passed: false, category });
  const graded = (tests, more) => ({ tests, declared: 2, ...more });
  assert.equal(failsOnBehaviour(graded([pass, failed("read")])), true);
  for (const [why, result] of [
    ["it never started", graded([failed("setup"), failed("setup")])],
    ["the twin refused", graded([failed("read"), failed("harness")])],
    ["a test is missing", graded([failed("read")])],
    ["it timed out", graded([pass, failed("read")], { timedOut: true })],
    ["it passed", graded([pass, pass])],
  ])
    assert.equal(failsOnBehaviour(result), false, why);
});
