// The doctor's invariants against the shipped add-on and its planted bugs, and examples of its answers.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkInvariants,
  formatInvariantReport,
} from "@apet97/clockify-addon-sdk/testing";
import { addon as shipped } from "../src/generated/addon.js";
import {
  doctorInvariants,
  PLANTABLE,
  scenario,
  SUBJECT_EMAIL,
} from "./invariants.js";
import { lab } from "./lab.js";
import { type Bug, planted } from "./planted.js";

const RUNS = Number(process.env.DOCTOR_RUNS ?? 30);

test("the shipped doctor keeps every invariant across seeded runs with faults", async () => {
  const report = await checkInvariants({
    addon: shipped,
    ...doctorInvariants(shipped),
    runs: RUNS,
  });
  assert.ok(report.ok, formatInvariantReport(report));
});

test("every planted cause is named when asked about anything", async () => {
  const run = await lab(scenario(new Set(PLANTABLE)));
  try {
    const asked = await run.ask({
      symptom: "any",
      member: SUBJECT_EMAIL,
      from: "2026-03-02",
      to: "2026-03-10",
    });
    const named = asked.diagnosis?.findings
      .map((finding) => finding.cause)
      .sort();
    assert.deepEqual(named, [...PLANTABLE].sort());
    assert.ok(
      Object.values(await run.uninstall()).every((count) => count === 0),
    );
  } finally {
    await run.close();
  }
  const report = await checkInvariants({
    addon: shipped,
    ...doctorInvariants(shipped, {
      plant: () => new Set(PLANTABLE),
      symptoms: ["any"],
    }),
    faults: [],
    runs: 1,
  });
  assert.ok(report.ok, formatInvariantReport(report));
});

const BUGS: Readonly<Record<Bug, string>> = {
  "drops-evidence": "every explanation cites the records it read",
  "ignores-member-time-zone":
    "it names each planted cause, or says what it could not read",
  "fixes-rates": "it never writes",
};

for (const [bug, invariant] of Object.entries(BUGS) as [Bug, string][]) {
  test(`planted bug ${bug} breaks "${invariant}"`, async () => {
    const variant = planted(bug);
    const report = await checkInvariants({
      addon: variant,
      ...doctorInvariants(variant),
      runs: 40,
    });
    assert.equal(report.ok, false, `${bug} passed every invariant`);
    assert.equal(
      report.failures[0]?.invariant,
      invariant,
      formatInvariantReport(report),
    );
  });
}

test("a member who is not in the workspace is a form error, not a guess", async () => {
  const run = await lab(scenario(new Set()));
  try {
    const asked = await run.ask({
      symptom: "any",
      member: "nobody@example.com",
      from: "2026-03-02",
      to: "2026-03-10",
    });
    assert.equal(asked.status, 400);
    assert.ok(asked.errors?.member);
    const longer = await run.ask({
      symptom: "any",
      member: SUBJECT_EMAIL,
      from: "2026-01-01",
      to: "2026-03-10",
    });
    assert.equal(longer.status, 400);
    assert.ok(longer.errors?.to);
  } finally {
    await run.close();
  }
});

test("with nothing to explain, it says so and names no cause", async () => {
  const run = await lab(scenario(new Set()));
  try {
    const asked = await run.ask({
      symptom: "any",
      member: SUBJECT_EMAIL,
      from: "2026-03-02",
      to: "2026-03-10",
    });
    assert.equal(asked.status, 200);
    assert.deepEqual(asked.diagnosis?.findings, []);
    assert.match(asked.message ?? "", /none of the causes/);
  } finally {
    await run.close();
  }
});

test("an empty period is explained by the list it read", async () => {
  const run = await lab(scenario(new Set()));
  try {
    const asked = await run.ask({
      symptom: "missing-entries",
      member: SUBJECT_EMAIL,
      from: "2026-04-01",
      to: "2026-04-03",
    });
    const findings = asked.diagnosis?.findings ?? [];
    assert.deepEqual(
      findings.map((finding) => finding.cause),
      ["no-entries"],
    );
    assert.ok(
      findings.every((finding) =>
        finding.evidence.some((id) => id.startsWith("read:")),
      ),
    );
  } finally {
    await run.close();
  }
});
