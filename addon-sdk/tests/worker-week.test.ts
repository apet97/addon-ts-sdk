import { expect, it } from "vitest";
import { scheduledWeek } from "../src/testing";

const NO_ANSWER = {
  kind: "unknown",
  action: "holidays.list",
  refusal: { reason: "No recording has\n this filter." },
};

/** A week in which these jobs fail at each start, and in which the emulator logs these requests at each start. */
async function week(jobs: readonly string[], asked: readonly object[]) {
  let now = Date.parse("2026-12-21T00:00:00Z");
  const requests: (typeof NO_ANSWER)[] = [];
  const results: object[] = [];
  return scheduledWeek({
    clock: { now: () => now, advance: (ms) => (now += ms), requests },
    db: { prepare: () => ({ all: () => Promise.resolve({ results }) }) },
    start: (at) => {
      requests.push(...(asked as (typeof NO_ANSWER)[]));
      for (const job of jobs)
        results.push({
          id: `${job} ${at}`,
          kind: JSON.stringify([job]),
          status: "failed",
          result_json: null,
          error: "The job failed.",
        });
      return Promise.resolve();
    },
  });
}

it("names a run without an answer of the emulator as not tested, and not as a failure of the add-on", async () => {
  const { lines, failed } = await week(["remind"], [NO_ANSWER]);
  expect(failed).toEqual([]);
  expect(lines).toEqual([
    "A week of remind: 56 × not tested, because the emulator has no recorded answer for holidays.list: No recording has " +
      "this filter., first on Monday 2026-12-21 03:00 UTC.",
  ]);
});

it("keeps a failure of the add-on, also beside a job whose request has no answer", async () => {
  const answered = { ...NO_ANSWER, kind: "observed" };
  const own = await week(["remind"], [answered]);
  expect(own.failed).toHaveLength(56);
  expect(own.failed[0]).toBe("remind on Monday 2026-12-21 03:00 UTC: failed, The job failed.");
  // Nobody can say which of the two asked, so both stay, with the request.
  const both = await week(["remind", "sweep"], [NO_ANSWER]);
  expect(both.failed).toHaveLength(112);
  expect(both.failed[1]).toBe(
    "sweep on Monday 2026-12-21 03:00 UTC: failed, The job failed. At that time the emulator has no recorded answer for " +
      "holidays.list: No recording has this filter.",
  );
});
