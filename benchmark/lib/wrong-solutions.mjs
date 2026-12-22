// The deliberately wrong solutions show that the hidden tests notice a fault. Each one has one planted fault.
import { failsOnBehaviour } from "./outcome.mjs";

/** The hidden tests that each wrong solution must fail, by `<task>/<folder>`. It must pass all others. */
export const PLANNED_FAILURES = Object.freeze({
  // The end of a date range is left out.
  "t10-hours-by-project/wrong": [
    "hours per project for November, largest first",
    "a one-day range counts only that day",
  ],
  // The installation creates the tags before it answers, while Clockify still refuses the new token.
  "t30-standard-tags/wrong-raw": [
    "installing sets up the standard tags, reusing what is there",
    "removing a name or uninstalling deletes nothing, and reinstalling creates no duplicates",
  ],
  // It takes each delivery for the entry as it is now, also one that comes late.
  "t33-team-hours-board/wrong": [
    "a late delivery of an older version changes nothing",
    "a deleted entry leaves the board, and a late delivery does not bring it back",
  ],
});

/**
 * Whether a wrong solution fails exactly the hidden tests that its planted fault breaks. One that fails for another
 * reason, such as a wrong address, proves nothing about the tests. The detail names each difference.
 */
export function failsAsPlanned(graded, planned) {
  const names = (list) => list.map((name) => JSON.stringify(name)).join(", ");
  const failed = graded.tests
    .filter((test) => !test.passed)
    .map((test) => test.name);
  const others = failed.filter((name) => !planned?.includes(name));
  const missing = (planned ?? []).filter((name) => !failed.includes(name));
  const detail = [
    ...(planned?.length ? [] : ["it names no hidden test that it must fail"]),
    ...(others.length ? [`it also fails ${names(others)}`] : []),
    ...(missing.length ? [`it does not fail ${names(missing)}`] : []),
  ].join("; ");
  return { ok: failsOnBehaviour(graded) && !detail, detail };
}
