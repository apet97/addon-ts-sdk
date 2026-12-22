import { expect, it } from "vitest";
import { compileSpec } from "../../create-clockify-addon/src/compile.mjs";
import {
  decisionRisks,
  decisionsOf,
  renderDecisions,
} from "../../create-clockify-addon/src/decisions.mjs";

/** What the proposal says about an add-on with these operations in each job, and which questions it leaves open. */
function proposed(request: string, jobs: Record<string, string[]>) {
  const spec = {
    specVersion: 2,
    key: "decision-reasons",
    name: "Decision reasons",
    description: "Does its work each hour.",
    runtime: "node",
    store: "sqlite",
    jobs: Object.fromEntries(
      Object.entries(jobs).map(([id, uses]) => [id, { every: "hour", uses }]),
    ),
  };
  const states = decisionsOf(spec, compileSpec(spec), request);
  return {
    open: states.filter(({ open }) => open).map(({ point }) => point.id),
    unasked: states.filter(({ unasked }) => unasked).map(({ point }) => point.id),
    text: renderDecisions(states).join("\n"),
    risks: decisionRisks(states, spec),
  };
}

it("asks about breaks and timers because of what the add-on reads, not because of a word", () => {
  const { open, text } = proposed(
    "Check the entries that are currently new, and mark those that break a rule with a tag.",
    { watch: ["users.list", "timeEntries.listForUser"] },
  );
  expect(open).toEqual(expect.arrayContaining(["period.runningTimers", "period.entryTypes"]));
  const reasons = text.split("### ").filter((part) => /^`period\.(running|entry)/.test(part));
  expect(reasons.map((part) => part.split("\n")[2])).toEqual(
    Array(2).fill("Asked because `jobs.watch` calls `timeEntries.listForUser`."),
  );
});

it("sees no risk about breaks and timers in the request for an add-on without time entries", () => {
  const { open, risks } = proposed(
    "Remind the people whose timesheet waits right now. Leave out people who are on time off or have a holiday.",
    { nudge: ["users.list", "approvals.list", "timeOff.list", "holidays.listInPeriod"] },
  );
  expect(open).toContain("period.timeZone");
  expect(risks).toEqual([]);
});

it("does not ask when a day starts because of the read that stopTimer needs", () => {
  const stops = [
    "timeEntries.listInProgress",
    "timeEntries.listForUser",
    "timeEntries.updateForUser",
  ];
  const request = "Stop each timer that has run for 12 hours.";
  const forgotten = proposed(request, { watch: stops });
  expect(forgotten.open).not.toContain("period.timeZone");
  // A request in another language can speak of a day, so the proposal lists the question as not asked.
  expect(forgotten.unasked).toContain("period.timeZone");
  const daily = proposed("Stop each timer at the end of the day.", { watch: stops });
  expect(daily.open).toContain("period.timeZone");
  expect(daily.text).toContain(
    'Asked because `jobs.watch` calls `timeEntries.listForUser`; `jobs.watch` runs; the request says "day".',
  );
  // The same read in a handler that stops nothing is a read of a period.
  const both = proposed(request, { watch: stops, total: ["timeEntries.listForUser"] });
  expect(both.text).toContain("Asked because `jobs.total` calls `timeEntries.listForUser`.");
});
