import { dayIn } from "@apet97/clockify115-sdk/dates";
import {
  durationSeconds,
  reportedMinorUnits,
  roundDuration,
  roundMinorUnits,
} from "@apet97/clockify115-sdk/domain";
import {
  CAUSES,
  type Cause,
  type Diagnosis,
  type Entry,
  type Evidence,
  type Finding,
  type Member,
  type Money,
  type ReadClaim,
  type Snapshot,
  type Symptom,
} from "./model.js";
import {
  clock,
  dayText,
  duration,
  elapsedSeconds,
  money,
  offsetMinutes,
  plural,
  verb,
  when,
} from "./words.js";

/** At most this many entries are cited for one cause; the text gives the full count. */
const CITED = 5;

type Check = (
  snapshot: Snapshot,
  cite: Citer,
) => Omit<Finding, "cause"> | undefined;

interface Citer {
  entry(entry: Entry): string;
  member(member: Member): string;
  setting(name: "round" | "timeRoundingInReports"): string;
  project(id: string): string;
  read(id: string): string;
  membership(member: Member): string;
}

/** Explain a symptom from what was read. Every finding cites records in the snapshot; nothing is guessed. */
export function diagnose(
  snapshot: Snapshot,
  symptom: Symptom,
  readOnly: readonly ReadClaim[],
): Diagnosis {
  const evidence = new Map<string, Evidence>();
  const cite = citer(snapshot, evidence);
  const causes =
    symptom === "any"
      ? [...new Set(Object.values(CAUSES).flat())]
      : CAUSES[symptom];
  const findings: Finding[] = [];
  for (const cause of causes) {
    const found = CHECKS[cause](snapshot, cite);
    if (found) findings.push({ cause, ...found });
  }
  const { subject, window } = snapshot;
  const period = `${dayText(window.from)} to ${dayText(window.to)} (${window.timeZone})`;
  const answer = [
    findings.length
      ? `For ${subject.name}, ${period}: ${plural(findings.length, "likely cause")}.`
      : `For ${subject.name}, ${period}: the records the doctor read show none of the causes it checks.`,
    ...findings.map(
      (finding) => `${finding.title}. ${finding.explanation} ${finding.next}`,
    ),
    ...snapshot.gaps.map((gap) => `Not checked: ${gap}`),
  ].join("\n\n");
  return {
    symptom,
    subject: { id: subject.id, name: subject.name },
    window,
    findings,
    evidence: [...evidence.values()],
    reads: snapshot.reads,
    gaps: snapshot.gaps,
    readOnly,
    answer,
  };
}

function citer(snapshot: Snapshot, evidence: Map<string, Evidence>): Citer {
  const add = (item: Evidence) => {
    if (!evidence.has(item.id)) evidence.set(item.id, item);
    return item.id;
  };
  const zone = snapshot.subject.timeZone ?? "UTC";
  return {
    entry: (entry) =>
      add({
        id: `entry:${entry.id}`,
        kind: "entry",
        read: entry.source,
        text:
          `Entry ${entry.id} "${entry.description || "No description"}": ${when(entry.start, zone)}` +
          (entry.end
            ? ` to ${when(entry.end, zone)}, ${duration(elapsedSeconds(entry.start, entry.end))}`
            : ", still running") +
          `, ${entry.billable ? "billable" : "non-billable"}, rate ${entry.hourlyRate ? money(entry.hourlyRate) + "/h" : "none"}.`,
      }),
    member: (member) =>
      add({
        id: `member:${member.id}`,
        kind: "member",
        read: member.source,
        text: `Member ${member.name} (${member.email}), profile time zone ${member.timeZone ?? "not set"}.`,
      }),
    membership: (member) =>
      add({
        id: `membership:${member.id}`,
        kind: "member",
        read: snapshot.membershipSource ?? member.source,
        text: `${member.name}'s workspace membership is deactivated (status INACTIVE).`,
      }),
    setting: (name) =>
      add({
        id: `setting:${name}`,
        kind: "setting",
        read: snapshot.settings.source,
        text:
          name === "round"
            ? `Workspace setting round: ${snapshot.settings.roundText ?? "not set"}.`
            : `Workspace setting timeRoundingInReports: ${String(snapshot.settings.timeRoundingInReports ?? "not given")}.`,
      }),
    project: (id) => {
      const project = snapshot.projects.find((row) => row.id === id);
      if (!project) throw new Error(`Project ${id} was not read.`);
      const own = project.memberRates[snapshot.subject.id];
      return add({
        id: `project:${id}`,
        kind: "project",
        read: project.source,
        text:
          `Project ${project.name}: project rate ${project.hourlyRate ? money(project.hourlyRate) + "/h" : "not set"}` +
          (own
            ? `, ${snapshot.subject.name}'s rate on it ${money(own)}/h.`
            : "."),
      });
    },
    read: (id) => {
      const read = snapshot.reads.find((row) => row.id === id);
      if (!read) throw new Error(`Read ${id} did not happen.`);
      return add({
        id: `read:${id}`,
        kind: "read",
        read: id,
        text: `${read.operation}: ${read.about}, ${plural(read.records, "record")}.`,
      });
    },
  };
}

const completed = (entries: readonly Entry[]) =>
  entries.filter(
    (entry): entry is Entry & { end: string } => entry.end !== undefined,
  );

/**
 * The rate Clockify applies to the subject's new time on a project now. An amount of 0 says that no rate is set;
 * undefined says that the doctor does not know the rate.
 */
function currentRate(snapshot: Snapshot, projectId: string): Money | undefined {
  const project = snapshot.projects.find((row) => row.id === projectId);
  if (!project) return undefined;
  return (
    project.memberRates[snapshot.subject.id] ??
    project.hourlyRate ??
    snapshot.fallbackRate
  );
}

/** The amount of entries at their rates, per currency. Different currencies are never added together. */
function total(
  rows: readonly { rate: Money; entry: Entry & { end: string } }[],
): string {
  const sums = new Map<string, number>();
  for (const { rate, entry } of rows)
    sums.set(
      rate.currency,
      (sums.get(rate.currency) ?? 0) +
        rate.amount * elapsedSeconds(entry.start, entry.end),
    );
  // The sums are whole numbers of minor units times seconds, so only the total is rounded, and once.
  return [...sums]
    .map(([currency, sum]) =>
      money({
        currency,
        amount: roundMinorUnits(reportedMinorUnits(sum / 3600)),
      }),
    )
    .join(" + ");
}

const CHECKS: Readonly<Record<Cause, Check>> = {
  "rate-change"(snapshot, cite) {
    const changed = completed(snapshot.entries).flatMap((entry) => {
      const now = entry.projectId
        ? currentRate(snapshot, entry.projectId)
        : undefined;
      if (!entry.billable || !entry.hourlyRate || !now || !entry.projectId)
        return [];
      if (
        now.currency === entry.hourlyRate.currency &&
        now.amount === entry.hourlyRate.amount
      )
        return [];
      return [{ entry, now, projectId: entry.projectId }];
    });
    const [first] = changed;
    if (!first) return undefined;
    const recorded = changed.map(({ entry }) => ({
      entry,
      rate: entry.hourlyRate as Money,
    }));
    const atNow = changed.map(({ entry, now }) => ({ entry, rate: now }));
    const sameCurrency = changed.every(
      ({ entry, now }) => entry.hourlyRate?.currency === now.currency,
    );
    return {
      title: "The rate changed after the time was recorded",
      explanation:
        `${plural(changed.length, "billable entry", "billable entries")} ${verb(changed.length, "keeps", "keep")} the rate in force when ${verb(changed.length, "it was", "they were")} recorded, ` +
        `for example ${money(first.entry.hourlyRate as Money)}/h on "${first.entry.description || "No description"}", ` +
        `while the rate for this work is now ${money(first.now)}/h. Clockify does not reprice past entries on its own, ` +
        `so ${verb(changed.length, "it comes", "they come")} to ${total(recorded)}` +
        (sameCurrency
          ? `, not the ${total(atNow)} the current rate would give.`
          : `; the current rate is in another currency, so the doctor does not compare the totals.`),
      next: "If the new rate should apply to this time too, an admin can change the rate again and choose to apply it to past entries.",
      evidence: [
        ...[...new Set(changed.map(({ projectId }) => projectId))].map(
          cite.project,
        ),
        ...changed.slice(0, CITED).map(({ entry }) => cite.entry(entry)),
      ],
    };
  },
  "no-rate"(snapshot, cite) {
    const missing = completed(snapshot.entries).filter(
      (entry) => entry.billable && entry.hourlyRate === null,
    );
    if (!missing.length) return undefined;
    const rows = missing.map((entry) => ({
      entry,
      rate: entry.projectId
        ? currentRate(snapshot, entry.projectId)
        : undefined,
    }));
    const priced = rows.flatMap(({ entry, rate }) =>
      rate?.amount && entry.projectId
        ? [{ entry, rate, projectId: entry.projectId }]
        : [],
    );
    const unset = rows.filter(({ rate }) => rate?.amount === 0).length;
    const unknown = missing.length - priced.length - unset;
    const first = priced.at(0);
    const part = (count: number, all: string) =>
      count === missing.length ? all : `${count} of them`;
    return {
      title: "Billable time without a rate",
      explanation: [
        `${plural(missing.length, "billable entry", "billable entries")} ${verb(missing.length, "carries", "carry")} no hourly rate, so ${verb(missing.length, "it counts", "they count")} as billable time with no amount.`,
        ...(first
          ? [
              `The rate for ${part(priced.length, "this work")} is now ${money(first.rate)}/h` +
                (priced.length > 1
                  ? `, for example on "${first.entry.description || "No description"}"`
                  : "") +
                `. Clockify does not reprice past entries on its own. At the current rate ${verb(priced.length, "it", "they")} would come to ${total(priced)}.`,
            ]
          : []),
        ...(unset
          ? [`No rate is set now for ${part(unset, "this work")}.`]
          : []),
        ...(unknown
          ? [
              `The doctor does not know the current rate for ${part(unknown, "this work")}.`,
            ]
          : []),
      ].join(" "),
      next: [
        ...(first
          ? [
              "If this time should be billed, an admin can change the rate again and choose to apply it to past entries.",
            ]
          : []),
        ...(unset
          ? [
              `Set a rate ${unset === missing.length ? "" : "where none is set, "}on the project, the member or the workspace, and apply it to past entries if this time should be billed.`,
            ]
          : []),
        ...(unknown
          ? [
              "Where the doctor does not know the rate, look in Clockify whether the project, the member or the workspace has one.",
            ]
          : []),
      ].join(" "),
      evidence: [
        ...[...new Set(priced.map(({ projectId }) => projectId))].map(
          cite.project,
        ),
        ...missing.slice(0, CITED).map(cite.entry),
      ],
    };
  },
  "not-billable"(snapshot, cite) {
    const free = completed(snapshot.entries).filter((entry) => !entry.billable);
    if (!free.length) return undefined;
    const seconds = free.reduce(
      (sum, entry) => sum + elapsedSeconds(entry.start, entry.end),
      0,
    );
    return {
      title: "Some time is not billable",
      explanation: `${plural(free.length, "entry", "entries")} (${duration(seconds)}) ${verb(free.length, "is", "are")} marked non-billable, so ${verb(free.length, "it adds", "they add")} time but no billable amount.`,
      next: "Mark the entries billable, or check the project's default billable setting, if this time should be billed.",
      evidence: free.slice(0, CITED).map(cite.entry),
    };
  },
  rounding(snapshot, cite) {
    const rule = snapshot.settings.round;
    if (!rule) return undefined;
    const step = durationSeconds(rule.minutes * 60);
    const moved = completed(snapshot.entries).flatMap((entry) => {
      const tracked = elapsedSeconds(entry.start, entry.end);
      const rounded = roundDuration(durationSeconds(tracked), step, rule.mode);
      return rounded === tracked ? [] : [{ entry, tracked, rounded }];
    });
    if (!moved.length) return undefined;
    const tracked = moved.reduce((sum, row) => sum + row.tracked, 0);
    const rounded = moved.reduce((sum, row) => sum + row.rounded, 0);
    const how = { nearest: "to the nearest", up: "up to", down: "down to" }[
      rule.mode
    ];
    return {
      title: "Reports round each entry",
      explanation:
        `This workspace rounds time ${how} ${rule.minutes} minutes when a report has rounding turned on. ` +
        `Clockify rounds every entry on its own, so ${plural(moved.length, "entry", "entries")} that took ${duration(tracked)} ` +
        `${verb(moved.length, "shows", "show")} as ${duration(rounded)} in a rounded report, and amounts follow the rounded time.`,
      next: "Turn rounding off in the report to see the tracked time, or change the rounding rule in the workspace settings.",
      evidence: [
        cite.setting("round"),
        ...(snapshot.settings.timeRoundingInReports === undefined
          ? []
          : [cite.setting("timeRoundingInReports")]),
        ...moved.slice(0, CITED).map(({ entry }) => cite.entry(entry)),
      ],
    };
  },
  "dst-shift"(snapshot, cite) {
    const zone = snapshot.subject.timeZone;
    if (!zone) return undefined;
    const shifted = completed(snapshot.entries).flatMap((entry) => {
      const change =
        offsetMinutes(entry.end, zone) - offsetMinutes(entry.start, zone);
      return change ? [{ entry, change }] : [];
    });
    const [first] = shifted;
    if (!first) return undefined;
    const { entry, change } = first;
    const worked = elapsedSeconds(entry.start, entry.end);
    const forward = change > 0;
    return {
      title: "Daylight saving time changed during the work",
      explanation:
        `On ${dayText(dayIn(entry.end, zone))} the clocks in ${zone} went ${forward ? "forward" : "back"} by ${duration(Math.abs(change) * 60)} ` +
        `while "${entry.description || "No description"}" was running. It ran from ${clock(entry.start, zone)} to ${clock(entry.end, zone)} on the clock, ` +
        `but ${duration(worked)} actually passed, and Clockify records the ${duration(worked)} worked, not the ${duration(worked + change * 60)} the clock suggests.` +
        (shifted.length > 1
          ? ` The same applies to ${plural(shifted.length - 1, "other entry", "other entries")}.`
          : ""),
      next: "Nothing is wrong with the entry. If the customer bills by clock times, use the duration Clockify shows.",
      evidence: [
        cite.member(snapshot.subject),
        ...shifted.slice(0, CITED).map((row) => cite.entry(row.entry)),
      ],
    };
  },
  "time-zone-day"(snapshot, cite) {
    const own = snapshot.subject.timeZone;
    const viewer = snapshot.viewer;
    const theirs = viewer?.timeZone;
    if (!own || !viewer || !theirs || viewer.id === snapshot.subject.id)
      return undefined;
    const moved = snapshot.entries.filter(
      (entry) => dayIn(entry.start, own) !== dayIn(entry.start, theirs),
    );
    const [first] = moved;
    if (!first) return undefined;
    return {
      title: "The entries fall on another day in your time zone",
      explanation:
        `Reports place each entry on the day it started in the time zone of the person viewing them. ${snapshot.subject.name} tracks time in ${own} ` +
        `and you view reports in ${theirs}, so ${plural(moved.length, "entry", "entries")} ${verb(moved.length, "appears", "appear")} on a different day: ` +
        `"${first.description || "No description"}" started on ${dayText(dayIn(first.start, own))} in ${own} ` +
        `but shows on ${dayText(dayIn(first.start, theirs))} for you.`,
      next: "Widen the report by a day on each side, or view it with the same time zone as the member.",
      evidence: [
        cite.member(snapshot.subject),
        cite.member(viewer),
        ...moved.slice(0, CITED).map(cite.entry),
      ],
    };
  },
  "deactivated-member"(snapshot, cite) {
    if (snapshot.deactivated !== true) return undefined;
    const subject = snapshot.subject;
    return {
      title: `${subject.name} is deactivated in this workspace`,
      explanation:
        `${subject.name}'s membership is deactivated. Reports and team lists show active members unless you include inactive ones, ` +
        (snapshot.entries.length
          ? `so their ${plural(snapshot.entries.length, "entry", "entries")} in this period ${verb(snapshot.entries.length, "is", "are")} left out of a report filtered to active members, although ${verb(snapshot.entries.length, "it still exists", "they still exist")}.`
          : "so they are left out of a report filtered to active members."),
      next: "In the report's team filter, include inactive members, or reactivate the member.",
      evidence: [
        cite.membership(subject),
        ...snapshot.entries.slice(0, CITED).map(cite.entry),
      ],
    };
  },
  "running-entry"(snapshot, cite) {
    const running = snapshot.entries.filter((entry) => entry.end === undefined);
    const [first] = running;
    if (!first) return undefined;
    const zone = snapshot.subject.timeZone ?? "UTC";
    return {
      title: "A timer is still running",
      explanation:
        `${plural(running.length, "entry", "entries")} started at ${when(first.start, zone)} ${running.length > 1 ? "are" : "is"} still running. ` +
        "Reports and totals count an entry only once its timer stops.",
      next: "Ask the member to stop the timer, or stop it for them if they forgot.",
      evidence: running.slice(0, CITED).map(cite.entry),
    };
  },
  "no-entries"(snapshot, cite) {
    if (snapshot.entries.length || !snapshot.entriesComplete) return undefined;
    const lists = snapshot.reads.filter(
      (read) => read.operation === "timeEntries.listForUser",
    );
    if (!lists.length) return undefined;
    return {
      title: "Clockify has no entries for this period",
      explanation: `Clockify returned no entries for ${snapshot.subject.name} that start between ${dayText(snapshot.window.from)} and the end of ${dayText(snapshot.window.to)} in ${snapshot.window.timeZone}.`,
      next: "Check the dates and the member, and whether the time was tracked in another workspace.",
      evidence: [
        cite.member(snapshot.subject),
        ...lists.map((read) => cite.read(read.id)),
      ],
    };
  },
};
