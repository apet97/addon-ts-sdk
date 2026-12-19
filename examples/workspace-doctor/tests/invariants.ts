// The doctor's business invariants, declared with defineInvariants of @apet97/clockify-addon-sdk/testing and
// checked with checkInvariants against the Clockify twin with faults. Each run plants random causes for one member,
// and an admin asks about random symptoms.
import assert from "node:assert/strict";
import type { CompiledAddon } from "@apet97/clockify-addon-sdk/define";
import {
  defineInvariants,
  type InvariantWorld,
} from "@apet97/clockify-addon-sdk/testing";
import type { emulateAddon } from "@apet97/clockify115-testkit/addon";
import { emulatorSettings } from "@apet97/clockify115-testkit/emulator";
import { tokenCodec } from "../src/generated/codec.js";
import { operations } from "../src/generated/operations.js";
import { type Cause, readOnlyProof, type Symptom } from "../src/lib/model.js";
import { ask, type Asked, member, OWNER, project, WORKSPACE } from "./lab.js";

export const SUBJECT = "0000000000000000000000e1";
export const SUBJECT_EMAIL = "sam.subject@example.com";
const PROJECT = "000000000000000000000a31";
const ZONE = "America/Los_Angeles";
export const PLANTABLE = [
  "dst-shift",
  "rounding",
  "rate-change",
  "deactivated-member",
  "time-zone-day",
  "running-entry",
] as const satisfies readonly Cause[];
export type Plantable = (typeof PLANTABLE)[number];
const FAULTS = [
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
export function random(seed: number) {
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
export function scenario(causes: ReadonlySet<Plantable>) {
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

const SYMPTOMS: readonly Symptom[] = [
  "any",
  "wrong-amounts",
  "missing-entries",
  "rounding",
  "time-zone",
];

/** The causes planted for a seed: each with even chance. */
export function causesOf(seed: number): ReadonlySet<Plantable> {
  const pick = random(seed);
  return new Set(PLANTABLE.filter(() => pick.chance(0.5)));
}

/** What an admin asked in a run and what the doctor answered. */
interface Question {
  readonly symptom: Symptom;
  readonly asked: Asked;
}
const questions = new WeakMap<InvariantWorld, Question[]>();
const askedIn = (world: InvariantWorld) => questions.get(world) ?? [];

type Twin = ReturnType<typeof emulateAddon>;
const twinOf = (world: InvariantWorld) => world.clock as unknown as Twin;

const JWT = /eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/;

export interface DoctorOptions {
  /** The causes planted for a run's seed. The default plants each with even chance. */
  readonly plant?: (seed: number) => ReadonlySet<Plantable>;
  /** The symptoms an admin may ask about. */
  readonly symptoms?: readonly Symptom[];
}

/** The doctor's rules for `addon`, the shipped add-on or a planted variant. */
export function doctorInvariants(
  addon: CompiledAddon,
  { plant = causesOf, symptoms = SYMPTOMS }: DoctorOptions = {},
) {
  return defineInvariants({
    emulator: (seed: number) => ({
      workspaceId: WORKSPACE,
      userId: OWNER,
      ...scenario(plant(seed)),
    }),
    env: {
      codec: tokenCodec(
        Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString(
          "base64",
        ),
      ),
    },
    invariants: [
      {
        name: "it never writes",
        check(world) {
          const scopes =
            (addon.definition as { scopes?: readonly string[] }).scopes ?? [];
          const write = scopes.find((scope) => !scope.endsWith("_READ"));
          if (write) return `declares ${write}`;
          const sent = twinOf(world).requests.filter(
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
        check(world) {
          const twin = twinOf(world);
          for (const { asked } of askedIn(world)) {
            const diagnosis = asked.diagnosis;
            if (!diagnosis) continue;
            const evidence = new Map(
              diagnosis.evidence.map((item) => [item.id, item]),
            );
            const reads = new Set(diagnosis.reads.map((read) => read.id));
            const sent = (action: string) =>
              twin.requests.filter(
                (request) =>
                  request.action === action && request.status === 200,
              ).length;
            for (const read of diagnosis.reads)
              if (
                sent(read.operation) <
                diagnosis.reads.filter((r) => r.operation === read.operation)
                  .length
              )
                return `read ${read.id} (${read.operation}) has no matching request`;
            for (const finding of diagnosis.findings) {
              if (!finding.evidence.length)
                return `${finding.cause} cites nothing`;
              for (const id of finding.evidence) {
                const item = evidence.get(id);
                if (!item) return `${finding.cause} cites unknown ${id}`;
                if (!reads.has(item.read))
                  return `${id} names read ${item.read}, which did not happen`;
                const [kind, key] = id.split(":");
                if (kind === "entry") {
                  const row = (
                    twin.state.entries as { id: string; userId?: string }[]
                  ).find((candidate) => candidate.id === key);
                  if (!row || row.userId !== diagnosis.subject.id)
                    return `${id} is not the member's entry`;
                }
                if (
                  kind === "project" &&
                  !(twin.state.projects as { id: string }[]).some(
                    (p) => p.id === key,
                  )
                )
                  return `${id} is not in the workspace`;
              }
            }
          }
          return undefined;
        },
      },
      {
        name: "it names each planted cause, or says what it could not read",
        check(world) {
          const causes = plant(world.seed);
          for (const { asked, symptom } of askedIn(world)) {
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
                return `asked about ${symptom}, missed ${cause}`;
            for (const cause of named)
              if (!causes.has(cause as Plantable))
                return `named ${cause}, which was not planted`;
          }
          return undefined;
        },
      },
      {
        name: "no token reaches a log or an answer",
        check(world) {
          const text = JSON.stringify([
            world.events,
            world.errors,
            askedIn(world).map(({ asked }) => asked),
          ]);
          if (text.includes(twinOf(world).authToken))
            return "the installation token leaked";
          if (JWT.test(text)) return "a token leaked";
          return undefined;
        },
      },
    ],
    removed: [
      {
        name: "uninstall leaves no rows",
        async check(world) {
          const residual = await world.app.residualData({
            workspaceId: world.workspaceId,
            addonId: world.addonId,
          });
          if (Object.values(residual).some((count) => count > 0))
            return JSON.stringify(residual);
        },
      },
    ],
    steps: [
      {
        name: "an admin asks about a symptom",
        async run(world) {
          const symptom = world.random.pick(symptoms);
          assert.ok(symptom, "Give at least one symptom.");
          world.note(`symptom ${symptom}`);
          const asked = await ask(world.clock, {
            symptom,
            member: SUBJECT_EMAIL,
            from: "2026-03-02",
            to: "2026-03-10",
          });
          questions.set(world, [...askedIn(world), { symptom, asked }]);
        },
      },
    ],
    faults: FAULTS,
    faultRate: 0.8,
    length: 2,
  });
}
