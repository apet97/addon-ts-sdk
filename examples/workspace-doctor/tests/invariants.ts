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
import { behavior } from "@apet97/clockify115-sdk/behavior";
import { tokenCodec } from "../src/generated/codec.js";
import { operations } from "../src/generated/operations.js";
import { type Cause, readOnlyProof, type Symptom } from "../src/lib/model.js";
import { ask, type Asked, member, OWNER, project, WORKSPACE } from "./lab.js";

const SUBJECT = "0000000000000000000000e1";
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
  "not-billable",
  "no-rate",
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

/** The workspace currencies a run may use, so an add-on that names one currency for every amount is caught. */
const CURRENCIES = ["EUR", "USD"] as const;

/**
 * One twin with the chosen causes planted for one member, and nothing else that would explain a symptom. Amounts
 * are in `currency`. With `memberRate`, the member has their own rate on the project (the current rate) and the
 * project's rate differs, so a doctor that reads the project's rate sees a rate change everywhere.
 */
export function scenario(
  causes: ReadonlySet<Plantable>,
  currency = "EUR",
  memberRate = false,
  /** The rounding step when rounding is planted. */
  roundMinutes = "15",
) {
  const has = (cause: Plantable) => causes.has(cause);
  const rate = (amount: number) => ({ amount, currency });
  const entry = (
    id: string,
    start: string,
    end: string | null,
    description: string,
    cents: number | null,
    billable = true,
  ) => ({
    id,
    userId: SUBJECT,
    projectId: PROJECT,
    billable,
    description,
    hourlyRate: cents === null ? null : rate(cents),
    timeInterval: { start, end },
  });
  const shift: readonly [string, string, string] = has("dst-shift")
    ? ["2026-03-08T09:30:00Z", "2026-03-08T11:30:00Z", "Night shift"]
    : ["2026-03-07T17:00:00Z", "2026-03-07T18:00:00Z", "Day shift"];
  /** The entry, only when its cause is planted. */
  const when = (cause: Plantable, made: ReturnType<typeof entry>) =>
    has(cause) ? [made] : [];
  const entries = [
    // Whole hours, the current rate, same day in both zones: explains nothing on its own.
    entry(
      "000000000000000000001501",
      "2026-03-03T17:00:00Z",
      "2026-03-03T19:00:00Z",
      "Planning",
      8000,
    ),
    // Planted, the shift crosses the DST change in the member's zone; otherwise it is an ordinary day.
    entry("000000000000000000001502", ...shift, 8000),
    // Planted, this entry's rate is below the current one.
    entry(
      "000000000000000000001503",
      "2026-03-04T17:00:00Z",
      "2026-03-04T20:00:00Z",
      "Design review",
      has("rate-change") ? 5000 : 8000,
    ),
    entry(
      "000000000000000000001504",
      "2026-03-05T17:00:00Z",
      // Planted, seconds within the minute: 1 h 07 min 40 s reads as 1 h 08 min, so a truncated duration is caught.
      has("rounding") ? "2026-03-05T18:07:40Z" : "2026-03-05T18:15:00Z",
      "Client call",
      8000,
    ),
    ...when(
      "time-zone-day",
      entry(
        "000000000000000000001505",
        "2026-03-06T03:00:00Z",
        "2026-03-06T04:00:00Z",
        "Late fix",
        8000,
      ),
    ),
    ...when(
      "not-billable",
      entry(
        "000000000000000000001507",
        "2026-03-10T17:00:00Z",
        "2026-03-10T18:00:00Z",
        "Internal sync",
        null,
        false,
      ),
    ),
    ...when(
      "no-rate",
      entry(
        "000000000000000000001508",
        "2026-03-10T19:00:00Z",
        "2026-03-10T20:00:00Z",
        "Unpriced work",
        null,
      ),
    ),
    ...when(
      "running-entry",
      entry(
        "000000000000000000001506",
        "2026-03-09T17:00:00Z",
        null,
        "Still going",
        8000,
      ),
    ),
  ];
  return {
    settings: {
      ...emulatorSettings(),
      round: has("rounding")
        ? { round: "Round up to", minutes: roundMinutes }
        : { round: "Round to nearest", minutes: "15" },
    },
    currency,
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
        memberRate
          ? project(PROJECT, "Website", rate(6000), [
              { userId: SUBJECT, hourlyRate: rate(8000) },
            ])
          : project(PROJECT, "Website", rate(8000), [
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
function causesOf(seed: number): ReadonlySet<Plantable> {
  const pick = random(seed);
  return new Set(PLANTABLE.filter(() => pick.chance(0.5)));
}

/** What an admin asked in a run and what the doctor answered. */
interface Question {
  readonly symptom: Symptom;
  readonly asked: Asked;
  /** Whether an entry fell on another day for the admin who asked, in the zone of that moment. */
  readonly anotherDay: boolean;
  /** The zone of the admin when they asked. The answer names it, and the admin can move later. */
  readonly timeZone: string;
}
/** The writes that the add-on sent in each run. */
const writes = new WeakMap<InvariantWorld, string[]>();
const questions = new WeakMap<InvariantWorld, Question[]>();
const askedIn = (world: InvariantWorld) => questions.get(world) ?? [];

type Twin = ReturnType<typeof emulateAddon>;
const twinOf = (world: InvariantWorld) => world.clock as unknown as Twin;

/** The twin's records, as the oracle reads them. */
interface TwinEntry {
  readonly id: string;
  readonly userId: string;
  readonly description: string;
  readonly billable: boolean;
  readonly hourlyRate: {
    readonly amount: number;
    readonly currency: string;
  } | null;
  readonly timeInterval: {
    readonly start: string;
    readonly end: string | null;
  };
}

/** "8 Mar 2026, 01:30" in the member's zone, formatted here rather than by the add-on. */
function at(instant: string) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: ZONE,
      day: "numeric",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(new Date(instant))
      .map(({ type, value }) => [type, value]),
  );
  return `${parts.day} ${parts.month} ${parts.year}, ${parts.hour}:${parts.minute}`;
}

/** The calendar day of an instant in a zone, worked out here rather than by the add-on. */
function dayIn(instant: string, timeZone: string) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(instant));
}

/**
 * Whether one of the member's entries in the asked period starts on another day for the admin who asks than for the
 * member. The admin is the installing user, whose time zone each run chooses: in UTC only the planted late entry
 * does, in the member's own zone none does, and far to the east ordinary afternoon entries do too.
 */
function onAnotherDay(
  world: InvariantWorld,
  period: { readonly start: string; readonly end: string },
): boolean {
  return (twinOf(world).state.entries as unknown as TwinEntry[]).some(
    ({ userId, timeInterval: { start } }) =>
      userId === SUBJECT &&
      Date.parse(start) >= Date.parse(period.start) &&
      Date.parse(start) < Date.parse(period.end) &&
      dayIn(start, ZONE) !== dayIn(start, world.setting.timeZone),
  );
}

/** "2 h 05 min" or "45 min". */
function span(ms: number) {
  const minutes = Math.round(ms / 60_000);
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return hours
    ? `${hours} h ${String(rest).padStart(2, "0")} min`
    : `${rest} min`;
}

const money = ({ amount, currency }: { amount: number; currency: string }) =>
  `${(amount / 100).toFixed(2)} ${currency}`;

/** What a cited record must say, from the twin's own record. */
function evidenceText(
  world: InvariantWorld,
  id: string,
  reads: readonly {
    id: string;
    operation: string;
    about: string;
    records: number;
  }[],
): string | undefined {
  const twin = twinOf(world);
  const [kind, key] = id.split(":") as [string, string];
  switch (kind) {
    case "entry": {
      const row = (twin.state.entries as unknown as TwinEntry[]).find(
        (entry) => entry.id === key,
      );
      if (!row) return undefined;
      const { start, end } = row.timeInterval;
      return (
        `Entry ${row.id} "${row.description}": ${at(start)}` +
        (end
          ? ` to ${at(end)}, ${span(Date.parse(end) - Date.parse(start))}`
          : ", still running") +
        `, ${row.billable ? "billable" : "non-billable"}, rate ${row.hourlyRate ? `${money(row.hourlyRate)}/h` : "none"}.`
      );
    }
    case "member": {
      const row = (
        twin.state.users as {
          id: string;
          name: string;
          email: string;
          settings?: { timeZone?: string };
        }[]
      ).find((user) => user.id === key);
      return (
        row &&
        `Member ${row.name} (${row.email}), profile time zone ${row.settings?.timeZone ?? "not set"}.`
      );
    }
    case "membership":
      return "Sam Subject's workspace membership is deactivated (status INACTIVE).";
    case "setting": {
      const settings = twin.settings as {
        round?: { round: string; minutes: string };
        timeRoundingInReports?: boolean;
      };
      if (key === "timeRoundingInReports")
        return `Workspace setting timeRoundingInReports: ${String(settings.timeRoundingInReports ?? "not given")}.`;
      const { round } = settings;
      return `Workspace setting round: ${round ? `${round.round} ${round.minutes} minutes` : "not set"}.`;
    }
    case "project": {
      type Rate = { amount: number; currency: string } | null;
      const row = (
        twin.state.projects as {
          id: string;
          name: string;
          hourlyRate: Rate;
          memberships?: { userId: string; hourlyRate: Rate }[];
        }[]
      ).find((project) => project.id === key);
      const own = row?.memberships?.find(
        (membership) => membership.userId === SUBJECT,
      )?.hourlyRate;
      return row?.hourlyRate
        ? `Project ${row.name}: project rate ${money(row.hourlyRate)}/h` +
            (own ? `, Sam Subject's rate on it ${money(own)}/h.` : ".")
        : undefined;
    }
    case "read": {
      const read = reads.find((row) => row.id === key);
      return (
        read &&
        `${read.operation}: ${read.about}, ${read.records} record${read.records === 1 ? "" : "s"}.`
      );
    }
  }
}

/** The text of a page, without tags and with entities read back. */
const pageText = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&")
    .replace(/\s+/g, " ");

const JWT = /eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/;

export interface DoctorOptions {
  /** The causes planted for a run's seed. The default plants each with even chance. */
  readonly plant?: (seed: number) => ReadonlySet<Plantable>;
  /** The symptoms an admin may ask about. */
  readonly symptoms?: readonly Symptom[];
  /** The workspace currency for a run's seed. The default picks EUR or USD. */
  readonly currency?: (seed: number) => string;
  /** Whether the member has their own rate on the project for a run's seed. The default picks either. */
  readonly memberRate?: (seed: number) => boolean;
  /** The workspace's timeRoundingInReports for a run's seed. The default picks either. */
  readonly roundingInReports?: (seed: number) => boolean;
  /** The planted rounding rule's step in minutes for a run's seed. The default picks 15 or 10. */
  readonly roundMinutes?: (seed: number) => string;
  /** Which of PERIODS an admin asks about in a run. The default alternates by seed. */
  readonly period?: (seed: number) => number;
}

/** The periods an admin asks about, and the window each is in the member's zone: PST before 8 Mar, PDT after. */
const PERIODS = [
  {
    from: "2026-03-02",
    to: "2026-03-10",
    start: "2026-03-02T08:00:00.000Z",
    end: "2026-03-11T07:00:00.000Z",
    heading: "2 Mar 2026 to 10 Mar 2026",
  },
  {
    from: "2026-03-01",
    to: "2026-03-12",
    start: "2026-03-01T08:00:00.000Z",
    end: "2026-03-13T07:00:00.000Z",
    heading: "1 Mar 2026 to 12 Mar 2026",
  },
] as const;

/** The doctor's rules for `addon`, the shipped add-on or a planted variant. */
export function doctorInvariants(
  addon: CompiledAddon,
  {
    plant = causesOf,
    symptoms = SYMPTOMS,
    currency = (seed) => random(seed ^ 0x5eed).pick(CURRENCIES),
    memberRate = (seed) => random(seed ^ 0x4a7e).chance(0.5),
    roundingInReports = (seed) => random(seed ^ 0x7177).chance(0.5),
    roundMinutes = (seed) => random(seed ^ 0x3010).pick(["15", "10"]),
    period = (seed) => seed % PERIODS.length,
  }: DoctorOptions = {},
) {
  return defineInvariants({
    emulator: (seed: number) => {
      const made = scenario(
        plant(seed),
        currency(seed),
        memberRate(seed),
        roundMinutes(seed),
      );
      return {
        workspaceId: WORKSPACE,
        userId: OWNER,
        ...made,
        settings: {
          ...made.settings,
          timeRoundingInReports: roundingInReports(seed),
        },
      };
    },
    env: {
      codec: tokenCodec(
        Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString(
          "base64",
        ),
      ),
    },
    transport(request, next, world) {
      if (request.method !== "GET")
        writes.set(world, [
          ...(writes.get(world) ?? []),
          `${request.method} ${new URL(request.url).pathname}`,
        ]);
      return next(request);
    },
    invariants: [
      {
        name: "it never writes",
        check(world) {
          world.compared(askedIn(world).length, "a question of an admin");
          const scopes =
            (addon.definition as { scopes?: readonly string[] }).scopes ?? [];
          const write = scopes.find((scope) => !scope.endsWith("_READ"));
          if (write) return `declares ${write}`;
          const sent = writes.get(world);
          if (sent) return `sent ${sent.join(", ")}`;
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
            world.compared(
              diagnosis.findings.length,
              "a diagnosis that explains something",
            );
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
          // Every planted cause is there whoever asks, but the day an entry falls on depends on the admin's zone.
          for (const { asked, symptom, anotherDay } of askedIn(world)) {
            const causes = new Set(plant(world.seed));
            causes.delete("time-zone-day");
            if (anotherDay) causes.add("time-zone-day");
            world.compared(causes.size, "a question about a planted cause");
            if (asked.status !== 200 || !asked.diagnosis)
              return `answered ${asked.status}`;
            const named = new Set(
              asked.diagnosis.findings.map((finding) => finding.cause),
            );
            const relevant = (cause: Plantable) =>
              symptom === "any" ||
              (
                {
                  "wrong-amounts": [
                    "rate-change",
                    "no-rate",
                    "not-billable",
                    "rounding",
                    "dst-shift",
                  ],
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
          world.compared(askedIn(world).length, "a question of an admin");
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
      {
        name: "the answer and the page say what the doctor read",
        async check(world) {
          const twin = twinOf(world);
          const asked = askedIn(world);
          for (const { asked: answer, symptom, timeZone } of asked) {
            if (timeZone !== world.setting.timeZone) continue;
            const d = answer.diagnosis;
            if (!d) continue;
            world.compared(1, "a diagnosis");
            if (answer.message !== d.answer)
              return "the message is not the diagnosis's answer";
            if (d.symptom !== symptom)
              return `symptom ${d.symptom}, asked ${symptom}`;
            if (
              JSON.stringify(d.subject) !==
              JSON.stringify({ id: SUBJECT, name: "Sam Subject" })
            )
              return `subject ${JSON.stringify(d.subject)}`;
            // Calendar days in the member's zone, instants worked out by hand.
            const days = PERIODS[period(world.seed)]!;
            const window = {
              from: days.from,
              to: days.to,
              timeZone: ZONE,
              start: days.start,
              end: days.end,
            };
            if (JSON.stringify(d.window) !== JSON.stringify(window))
              return `window ${JSON.stringify(d.window)}`;
            const opening = d.findings.length
              ? `${d.findings.length} likely cause${d.findings.length === 1 ? "" : "s"}.`
              : "the records the doctor read show none of the causes it checks.";
            const answerText = [
              `For Sam Subject, ${days.heading} (${ZONE}): ${opening}`,
              ...d.findings.map(
                (f) => `${f.title}. ${f.explanation} ${f.next}`,
              ),
              ...d.gaps.map((gap) => `Not checked: ${gap}`),
            ].join("\n\n");
            if (d.answer !== answerText)
              return `answer ${JSON.stringify(d.answer)}`;
            for (const item of d.evidence) {
              if (
                item.kind !==
                  ({ membership: "member" } as Record<string, string>)[
                    item.id.split(":")[0]!
                  ] &&
                item.kind !== item.id.split(":")[0]
              )
                return `${item.id} has kind ${item.kind}`;
              const want = evidenceText(world, item.id, d.reads);
              if (item.text !== want)
                return `${item.id} says ${JSON.stringify(item.text)}, but the record says ${JSON.stringify(want)}`;
            }
            // The rounding figures, worked out here: the planted entry took 1 h 07 min 40 s and is the only one off
            // the step, so a report rounding up to the step shows it as 1 h and one step.
            const rounding = d.findings.find((f) => f.cause === "rounding");
            const step = (twin.settings as { round?: { minutes: string } })
              .round?.minutes;
            if (
              rounding &&
              !(
                rounding.explanation.includes(
                  `rounds time up to ${step} minutes`,
                ) &&
                rounding.explanation.includes(
                  `1 entry that took 1 h 08 min shows as 1 h ${step} min`,
                )
              )
            )
              return `rounding explanation ${JSON.stringify(rounding.explanation)}`;
            // The twin's own member list; it fits one page, and the doctor counts the pages it read.
            const listed = (await (
              await twin.fetch(
                new Request(
                  `${twin.url}/workspaces/${WORKSPACE}/users?status=ALL&page-size=50`,
                  { headers: { "x-api-key": "local" } },
                ),
              )
            ).json()) as { id: string }[];
            const deactivated = plant(world.seed).has("deactivated-member");
            const subjectEntries = (
              twin.state.entries as unknown as TwinEntry[]
            ).filter((entry) => entry.userId === SUBJECT).length;
            for (const read of d.reads) {
              const want = {
                "workspace settings": 1,
                "the member list, for your own time zone": listed.length,
                "members with this email": 1,
                "deactivated members with this email": deactivated ? 1 : 0,
                [`Sam Subject's entries from ${window.from} to ${window.to}`]: d
                  .gaps.length
                  ? undefined
                  : subjectEntries,
                [`project ${PROJECT}`]: 1,
              }[read.about];
              if (want !== undefined && read.records !== want)
                return `read ${read.id} (${read.about}) counts ${read.records} records, the twin has ${want}`;
            }
            const claims = operations["actions.diagnose"].map((operation) => {
              const claim = behavior(operation).effect.find(({ id }) =>
                id.endsWith(".effect"),
              )!;
              return { operation, claim: claim.id, label: claim.label };
            });
            if (JSON.stringify(d.readOnly) !== JSON.stringify(claims))
              return `readOnly ${JSON.stringify(d.readOnly)}`;
          }
          // The page shows the latest diagnosis, field by field.
          const latest = asked.at(-1)?.asked.diagnosis;
          if (!latest) return undefined;
          const page = await twin.sendComponent("/components/doctor", {
            role: "owner",
          });
          if (page.status !== 200) return `the page answered ${page.status}`;
          const text = pageText(await page.text());
          const cited = new Map(
            latest.evidence.map((item) => [item.id, item.text]),
          );
          const shown = [
            `Latest diagnosis: ${latest.subject.name}, ${latest.window.from} to ${latest.window.to}`,
            ...latest.findings.map(
              (f) =>
                `${f.title}. ${f.explanation} ${f.next} Evidence: ${f.evidence.map((id) => cited.get(id)).join(" ")}`,
            ),
            ...latest.gaps.map((gap) => `Not checked: ${gap}`),
            ...latest.reads.map(
              (read) =>
                `${read.id} ${read.operation} ${read.about} ${read.records}`,
            ),
          ];
          for (const item of shown)
            if (!text.includes(item.replace(/\s+/g, " ")))
              return `the page does not show ${JSON.stringify(item)}`;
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
          world.compared(1, "a workspace that removed the add-on");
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
            from: PERIODS[period(world.seed)]!.from,
            to: PERIODS[period(world.seed)]!.to,
          });
          questions.set(world, [
            ...askedIn(world),
            {
              symptom,
              asked,
              anotherDay: onAnotherDay(world, PERIODS[period(world.seed)]!),
              timeZone: world.setting.timeZone,
            },
          ]);
        },
      },
    ],
    faults: FAULTS,
    faultRate: 0.8,
    length: 2,
  });
}
