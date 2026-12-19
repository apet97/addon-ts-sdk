import assert from "node:assert/strict";
import { test } from "node:test";
import { lab, SCENARIOS } from "./lab.js";

// One positive case per planted cause, with the words a support agent passes on.
const WORDS = {
  dst: /clocks in America\/Los_Angeles went forward by 1 h 00 min.*2 h 00 min actually passed/s,
  rounding: /rounds time up to 15 minutes.*1 h 07 min shows as 1 h 15 min/s,
  rate: /50\.00 EUR\/h.*now 80\.00 EUR\/h.*150\.00 EUR, not the 240\.00 EUR/s,
  filtered:
    /Ines Gone's membership is deactivated.*1 entry in this period is left out/s,
} as const;

for (const [name, scenario] of Object.entries(SCENARIOS) as [
  keyof typeof SCENARIOS,
  (typeof SCENARIOS)[keyof typeof SCENARIOS],
][]) {
  test(`names the planted cause with its evidence: ${name}`, async (t) => {
    const run = await lab(scenario.twin);
    t.after(() => run.close());
    const asked = await run.ask(scenario.question);
    assert.equal(asked.status, 200);
    const finding = asked.diagnosis?.findings.find(
      (row) => row.cause === scenario.cause,
    );
    assert.ok(finding, `${name}: ${asked.message}`);
    assert.match(asked.message ?? "", WORDS[name]);
    assert.ok(finding.evidence.length > 0);

    const page = await run.clock.sendComponent("/components/doctor");
    const html = await page.text();
    assert.match(html, /Latest diagnosis/);
    assert.match(html, /What the doctor read/);
    assert.ok(html.includes(finding.title.replaceAll("'", "&#39;")), html);
  });
}

test("the rate check stays quiet when the rate did not change", async (t) => {
  const { twin, question } = SCENARIOS.rate;
  const [entry] = twin.seed.entries;
  const run = await lab({
    ...twin,
    seed: {
      ...twin.seed,
      entries: [{ ...entry, hourlyRate: { amount: 8000, currency: "EUR" } }],
    },
  });
  t.after(() => run.close());
  const asked = await run.ask(question);
  assert.deepEqual(asked.diagnosis?.findings, []);
});

test("an entry that does not cross a clock change is not a DST shift", async (t) => {
  const { twin, question } = SCENARIOS.dst;
  const [entry] = twin.seed.entries;
  const run = await lab({
    ...twin,
    seed: {
      ...twin.seed,
      entries: [
        {
          ...entry,
          timeInterval: {
            start: "2026-03-08T12:00:00Z",
            end: "2026-03-08T14:00:00Z",
          },
        },
      ],
    },
  });
  t.after(() => run.close());
  const asked = await run.ask(question);
  assert.deepEqual(asked.diagnosis?.findings, []);
});
