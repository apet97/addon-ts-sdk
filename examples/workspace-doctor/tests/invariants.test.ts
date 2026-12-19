// The doctor's business invariants as seeded property tests against the Clockify twin with faults.
// Each rule has the { name, check(world) } shape of defineInvariants in @apet97/clockify-addon-sdk/testing.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { CompiledAddon } from "@apet97/clockify-addon-sdk/define";
import { emulatorSettings } from "@apet97/clockify115-testkit/emulator";
import { addon as shipped } from "../src/generated/addon.js";
import { operations } from "../src/generated/operations.js";
import { type Cause, readOnlyProof, type Symptom } from "../src/lib/model.js";
import { type Asked, lab, type Lab, member, project } from "./lab.js";
import { type Bug, planted } from "./planted.js";

const RUNS = Number(process.env.DOCTOR_RUNS ?? 12);
const SUBJECT = "0000000000000000000000e1";
const SUBJECT_EMAIL = "sam.subject@example.com";
const PROJECT = "000000000000000000000a31";
const ZONE = "America/Los_Angeles";
const PLANTABLE = [
  "dst-shift",
  "rounding",
  "rate-change",
  "deactivated-member",
  "time-zone-day",
  "running-entry",
] as const satisfies readonly Cause[];
type Plantable = (typeof PLANTABLE)[number];
const FAULTS = [
  undefined,
  { kind: "clockify-429", remaining: 1, retryAfter: 1 },
  { kind: "proxy-429", remaining: 1 },
  { kind: "clockify-429", remaining: 1, operation: "timeEntries.listForUser" },
  {
    kind: "skip-page",
    remaining: 1,
    page: 1,
    operation: "timeEntries.listForUser",
  },
] as const;

/** A small seeded random source, so a failing seed replays. */
function random(seed: number) {
  let state = seed >>> 0 || 1;
  const next = () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 2 ** 32;
  };
  return {
    chance: (p: number) => next() < p,
    pick: <T>(items: readonly T[]): T =>
      items[Math.floor(next() * items.length)] as T,
  };
}

const rate = (amount: number) => ({ amount, currency: "EUR" });
const entry = (
  id: string,
  start: string,
  end: string | null,
  description: string,
  cents: number,
) => ({
  id,
  userId: SUBJECT,
  projectId: PROJECT,
  billable: true,
  description,
  hourlyRate: rate(cents),
  timeInterval: { start, end },
});

/** One twin with the chosen causes planted for one member, and nothing else that would explain a symptom. */
function scenario(causes: ReadonlySet<Plantable>) {
  const has = (cause: Plantable) => causes.has(cause);
  const entries = [
    // Whole hours, the current rate, same day in both zones: explains nothing on its own.
    entry(
      "000000000000000000001501",
      "2026-03-03T17:00:00Z",
      "2026-03-03T19:00:00Z",
      "Planning",
      8000,
    ),
    has("dst-shift")
      ? entry(
          "000000000000000000001502",
          "2026-03-08T09:30:00Z",
          "2026-03-08T11:30:00Z",
          "Night shift",
          8000,
        )
      : entry(
          "000000000000000000001502",
          "2026-03-07T17:00:00Z",
          "2026-03-07T18:00:00Z",
          "Day shift",
          8000,
        ),
    has("rate-change")
      ? entry(
          "000000000000000000001503",
          "2026-03-04T17:00:00Z",
          "2026-03-04T20:00:00Z",
          "Design review",
          5000,
        )
      : entry(
          "000000000000000000001503",
          "2026-03-04T17:00:00Z",
          "2026-03-04T20:00:00Z",
          "Design review",
          8000,
        ),
    has("rounding")
      ? entry(
          "000000000000000000001504",
          "2026-03-05T17:00:00Z",
          "2026-03-05T18:07:00Z",
          "Client call",
          8000,
        )
      : entry(
          "000000000000000000001504",
          "2026-03-05T17:00:00Z",
          "2026-03-05T18:15:00Z",
          "Client call",
          8000,
        ),
    ...(has("time-zone-day")
      ? [
          entry(
            "000000000000000000001505",
            "2026-03-06T03:00:00Z",
            "2026-03-06T04:00:00Z",
            "Late fix",
            8000,
          ),
        ]
      : []),
    ...(has("running-entry")
      ? [
          entry(
            "000000000000000000001506",
            "2026-03-09T17:00:00Z",
            null,
            "Still going",
            8000,
          ),
        ]
      : []),
  ];
  return {
    settings: {
      ...emulatorSettings(),
      round: has("rounding")
        ? { round: "Round up to", minutes: "15" }
        : { round: "Round to nearest", minutes: "15" },
    },
    currency: "EUR",
    seed: {
      users: [
        member(
          SUBJECT,
          "Sam Subject",
          ZONE,
          has("deactivated-member") ? "INACTIVE" : "ACTIVE",
        ),
      ],
      projects: [
        project(PROJECT, "Website", rate(8000), [
          { userId: SUBJECT, hourlyRate: null },
        ]),
      ],
      entries,
    },
  };
}

interface World {
  readonly run: Lab;
  readonly addon: CompiledAddon;
  readonly asked: Asked;
  readonly symptom: Symptom;
  readonly planted: ReadonlySet<Plantable>;
  readonly fault: (typeof FAULTS)[number];
}

interface Invariant {
  readonly name: string;
  check(world: World): string | undefined;
}

const JWT = /eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/;

export const invariants: readonly Invariant[] = [
  {
    name: "it never writes",
    check({ run, addon }) {
      const scopes =
        (addon.definition as { scopes?: readonly string[] }).scopes ?? [];
      const write = scopes.find((scope) => !scope.endsWith("_READ"));
      if (write) return `declares ${write}`;
      const sent = run.clock.requests.filter(
        (request) => request.method !== "GET",
      );
      if (sent.length)
        return `sent ${sent.map((r) => `${r.method} ${r.action}`).join(", ")}`;
      try {
        readOnlyProof(operations["actions.diagnose"]);
      } catch (error) {
        return String(error);
      }
      return undefined;
    },
  },
  {
    name: "every explanation cites the records it read",
    check({ run, asked }) {
      const diagnosis = asked.diagnosis;
      if (!diagnosis) return undefined;
      const evidence = new Map(
        diagnosis.evidence.map((item) => [item.id, item]),
      );
      const reads = new Set(diagnosis.reads.map((read) => read.id));
      const sent = (action: string) =>
        run.clock.requests.filter(
          (request) => request.action === action && request.status === 200,
        ).length;
      for (const read of diagnosis.reads)
        if (
          sent(read.operation) <
          diagnosis.reads.filter((r) => r.operation === read.operation).length
        )
          return `read ${read.id} (${read.operation}) has no matching request`;
      for (const finding of diagnosis.findings) {
        if (!finding.evidence.length) return `${finding.cause} cites nothing`;
        for (const id of finding.evidence) {
          const item = evidence.get(id);
          if (!item) return `${finding.cause} cites unknown ${id}`;
          if (!reads.has(item.read))
            return `${id} names read ${item.read}, which did not happen`;
          const [kind, key] = id.split(":");
          if (kind === "entry") {
            const row = (
              run.clock.state.entries as { id: string; userId?: string }[]
            ).find((candidate) => candidate.id === key);
            if (!row || row.userId !== diagnosis.subject.id)
              return `${id} is not the member's entry`;
          }
          if (
            kind === "project" &&
            !(run.clock.state.projects as { id: string }[]).some(
              (p) => p.id === key,
            )
          )
            return `${id} is not in the workspace`;
        }
      }
      return undefined;
    },
  },
  {
    name: "it names each planted cause, or says what it could not read",
    check({ asked, symptom, planted: causes }) {
      if (asked.status !== 200 || !asked.diagnosis)
        return `answered ${asked.status}`;
      const named = new Set(
        asked.diagnosis.findings.map((finding) => finding.cause),
      );
      const relevant = (cause: Plantable) =>
        symptom === "any" ||
        (
          {
            "wrong-amounts": ["rate-change", "rounding", "dst-shift"],
            "missing-entries": [
              "deactivated-member",
              "time-zone-day",
              "running-entry",
            ],
            rounding: ["rounding"],
            "time-zone": ["dst-shift", "time-zone-day"],
          }[symptom] as readonly string[]
        ).includes(cause);
      const incomplete = asked.diagnosis.gaps.length > 0;
      for (const cause of causes)
        if (
          relevant(cause) &&
          !named.has(cause) &&
          !(incomplete && cause !== "deactivated-member")
        )
          return `missed ${cause}`;
      for (const cause of named)
        if (!causes.has(cause as Plantable))
          return `named ${cause}, which was not planted`;
      return undefined;
    },
  },
  {
    name: "no token reaches a log or an answer",
    check({ run, asked }) {
      const text = JSON.stringify([run.events, run.errors, asked]);
      if (text.includes(run.clock.authToken))
        return "the installation token leaked";
      if (JWT.test(text)) return "a token leaked";
      return undefined;
    },
  },
];

const SYMPTOMS: readonly Symptom[] = [
  "any",
  "wrong-amounts",
  "missing-entries",
  "rounding",
  "time-zone",
];

/** Run the property: random planted causes, symptoms and faults; return the first violation. */
async function property(addon: CompiledAddon, runs = RUNS, first = 1) {
  for (let seed = first; seed < first + runs; seed++) {
    const pick = random(seed);
    const causes = new Set(PLANTABLE.filter(() => pick.chance(0.5)));
    const symptom = pick.pick(SYMPTOMS);
    const fault = pick.pick(FAULTS);
    const run = await lab(
      { ...scenario(causes), ...(fault && { faults: [fault] }) },
      addon,
    );
    try {
      const asked = await run.ask({
        symptom,
        member: SUBJECT_EMAIL,
        from: "2026-03-02",
        to: "2026-03-10",
      });
      const world: World = {
        run,
        addon,
        asked,
        symptom,
        planted: causes,
        fault,
      };
      for (const rule of invariants) {
        const broken = rule.check(world);
        if (broken)
          return {
            invariant: rule.name,
            seed,
            message: broken,
            trace: `symptom ${symptom}, planted ${[...causes].join(", ") || "nothing"}, fault ${fault?.kind ?? "none"}`,
          };
      }
      const residual = await run.uninstall();
      if (Object.values(residual).some((count) => count > 0))
        return {
          invariant: "uninstall leaves no rows",
          seed,
          message: JSON.stringify(residual),
          trace: "",
        };
    } finally {
      await run.close();
    }
  }
  return undefined;
}

test("the shipped doctor keeps every invariant across seeded runs with faults", async () => {
  const failure = await property(shipped);
  assert.equal(failure, undefined, JSON.stringify(failure, null, 2));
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
    for (const rule of invariants)
      assert.equal(
        rule.check({
          run,
          addon: shipped,
          asked,
          symptom: "any",
          planted: new Set(PLANTABLE),
          fault: undefined,
        }),
        undefined,
        rule.name,
      );
    assert.ok(
      Object.values(await run.uninstall()).every((count) => count === 0),
    );
  } finally {
    await run.close();
  }
});

const BUGS: Readonly<Record<Bug, string>> = {
  "drops-evidence": "every explanation cites the records it read",
  "ignores-member-time-zone":
    "it names each planted cause, or says what it could not read",
  "fixes-rates": "it never writes",
};

for (const [bug, invariant] of Object.entries(BUGS) as [Bug, string][]) {
  test(`planted bug ${bug} breaks "${invariant}"`, async () => {
    const failure = await property(planted(bug), 40);
    assert.ok(failure, `${bug} passed every invariant`);
    assert.equal(failure.invariant, invariant, JSON.stringify(failure));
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
