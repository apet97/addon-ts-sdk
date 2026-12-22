import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { PLANNED_FAILURES, failsAsPlanned } from "./wrong-solutions.mjs";

const benchmark = join(import.meta.dirname, "..");
const graded = (failed, passed = []) => {
  const tests = [
    ...failed.map((name) => ({ name, passed: false, category: "read" })),
    ...passed.map((name) => ({ name, passed: true })),
  ];
  return { tests, declared: tests.length };
};

test("each wrong solution names hidden tests of its task", () => {
  const solutions = join(benchmark, "solutions");
  const wrong = readdirSync(solutions).flatMap((task) =>
    readdirSync(join(solutions, task))
      .filter((kind) => kind.startsWith("wrong"))
      .map((kind) => `${task}/${kind}`),
  );
  assert.deepEqual(Object.keys(PLANNED_FAILURES).sort(), wrong.sort());
  for (const [solution, names] of Object.entries(PLANNED_FAILURES)) {
    const [task] = solution.split("/");
    const hidden = readFileSync(
      join(benchmark, "hidden", `${task}.test.mjs`),
      "utf8",
    );
    for (const name of names)
      assert.ok(hidden.includes(JSON.stringify(name)), `${solution}: ${name}`);
  }
});

test("a wrong solution must fail exactly the hidden tests that it names", () => {
  assert.deepEqual(failsAsPlanned(graded(["a", "b"], ["c"]), ["a", "b"]), {
    ok: true,
    detail: "",
  });
  for (const [result, planned, detail] of [
    // Such as t30 without the version in its addresses: every test failed, so the planted fault showed nothing.
    [graded(["a", "b", "c"]), ["a", "b"], 'it also fails "c"'],
    [graded(["a"], ["b"]), ["a", "b"], 'it does not fail "b"'],
    [graded([], ["a"]), ["a"], 'it does not fail "a"'],
    [
      graded(["a"]),
      undefined,
      'it names no hidden test that it must fail; it also fails "a"',
    ],
  ])
    assert.deepEqual(failsAsPlanned(result, planned), { ok: false, detail });
  assert.equal(
    failsAsPlanned({ ...graded(["a"]), timedOut: true }, ["a"]).ok,
    false,
  );
});
