import { batchId } from "../src/lib/destination.js";
import { bounds, type Period, type Transition } from "../src/lib/periods.js";
import {
  MANAGER,
  MANAGER2,
  OUTSIDER,
  PAYROLL,
  WEEKS,
  type Lab,
  type SinkFault,
} from "./lab.js";
import type { Invariant, Step, Suite, World } from "./property.js";

const HOUR = 3_600_000;
/** MANAGER2 is both a manager and a payroll officer, so the rule that an approver may not confirm is tested. */
const MANAGERS = [MANAGER, MANAGER2];
const OFFICERS = [PAYROLL, MANAGER2];
const ACTORS = [MANAGER, MANAGER2, PAYROLL, OUTSIDER];
const STALE = "0".repeat(64);

/** Seconds per person in a week, computed from the twin's entries: the oracle, independent of the add-on. */
function twinSeconds(lab: Lab, start: string): Map<string, number> {
  const { from, to } = bounds(start);
  const seconds = new Map<string, number>();
  for (const entry of lab.entries()) {
    const began = Date.parse(entry.timeInterval.start);
    if (!(began >= from && began < to) || !entry.timeInterval.end) continue;
    const length = Math.round(
      (Date.parse(entry.timeInterval.end) - began) / 1000,
    );
    seconds.set(entry.userId, (seconds.get(entry.userId) ?? 0) + length);
  }
  return seconds;
}

function sameTime(lab: Lab, period: Period): string | undefined {
  const twin = twinSeconds(lab, period.start);
  const stored = new Map(
    period.lines
      .filter(({ seconds }) => seconds > 0)
      .map(({ userId, seconds }) => [userId, seconds]),
  );
  for (const [userId, seconds] of twin)
    if (stored.get(userId) !== seconds)
      return `Week ${period.start} is ${period.stage} with ${stored.get(userId) ?? 0} s for ${userId}, but Clockify has ${seconds} s, and nothing flags it.`;
  for (const userId of stored.keys())
    if (!twin.has(userId))
      return `Week ${period.start} holds time for ${userId} that Clockify no longer has, and nothing flags it.`;
}

const approvedValueNeverChangesSilently: Invariant = {
  name: "an approved value never changes silently",
  async check({ lab }) {
    for (const period of await lab.periods()) {
      if (!["approved", "confirmed", "exported"].includes(period.stage))
        continue;
      if (period.changedAfterExport) continue;
      const problem = sameTime(lab, period);
      if (problem) return problem;
    }
  },
};

const exportedIsWhatWasApproved: Invariant = {
  name: "an export carries exactly the lines a manager approved and payroll confirmed",
  async check({ lab }) {
    const periods = new Map(
      (await lab.periods()).map((period) => [period.start, period]),
    );
    for (const sent of lab.sink.received) {
      const period = periods.get(sent.start);
      if (!period)
        return `A batch for ${sent.start} was sent without a stored week.`;
      const approved = period.history.some(
        (item, index) =>
          item.event === "confirmed" &&
          item.digest === sent.digest &&
          period.history
            .slice(0, index)
            .some(
              (before) =>
                before.event === "approved" && before.digest === sent.digest,
            ),
      );
      if (!approved)
        return `The batch for ${sent.start} carries lines that were not approved and confirmed.`;
    }
  },
};

const exportedOncePerPeriod: Invariant = {
  name: "an export is sent once per period",
  async check({ lab }) {
    for (const start of WEEKS) {
      const commits = lab.sink.commitsOf(start);
      if (commits > 1)
        return `The payroll system kept ${commits} batches for the week of ${start}.`;
      const key = batchId(lab.identity.workspaceId, start);
      if (
        lab.sink.received.some(
          (item) => item.start === start && item.key !== key,
        )
      )
        return `An attempt for ${start} used another batch ID.`;
    }
  },
};

/** Replay a week's history as a state machine. Each step must be legal and by a person allowed to take it. */
function walk(period: Period): string | undefined {
  let stage: Period["stage"] | "none" = "none";
  let approver: string | undefined;
  let exportStatus: string | undefined;
  const wrong = (item: Transition, why: string) =>
    `Week ${period.start}: ${item.event} by ${item.by} from ${stage}: ${why}.`;
  for (const item of period.history) {
    switch (item.event) {
      case "prepare":
        if (!MANAGERS.includes(item.by)) return wrong(item, "not a manager");
        if (!["none", "open", "changed"].includes(stage))
          return wrong(item, "not preparable");
        stage = "preparing";
        approver = undefined;
        exportStatus = undefined;
        break;
      case "prepared":
        if (item.by !== "system" || stage !== "preparing")
          return wrong(item, "not a preparation");
        stage = "open";
        break;
      case "approved":
        if (!MANAGERS.includes(item.by)) return wrong(item, "not a manager");
        if (stage !== "open") return wrong(item, "not open");
        stage = "approved";
        approver = item.by;
        break;
      case "confirmed":
        if (!OFFICERS.includes(item.by))
          return wrong(item, "not a payroll officer");
        if (item.by === approver)
          return wrong(item, "the approver confirmed their own approval");
        if (stage !== "approved") return wrong(item, "not approved");
        stage = "confirmed";
        exportStatus = "queued";
        break;
      case "retry":
        if (!OFFICERS.includes(item.by))
          return wrong(item, "not a payroll officer");
        if (stage !== "confirmed" || exportStatus !== "refused")
          return wrong(item, "nothing to retry");
        exportStatus = "queued";
        break;
      case "sending":
      case "export-refused":
      case "export-uncertain":
      case "exported":
        if (item.by !== "system" || stage !== "confirmed")
          return wrong(item, "not an export");
        exportStatus = item.event;
        if (item.event === "export-refused") exportStatus = "refused";
        if (item.event === "exported") stage = "exported";
        break;
      case "changed":
        if (
          item.by !== "system" ||
          !["open", "approved", "confirmed"].includes(stage)
        )
          return wrong(item, "not a reopening");
        stage = "changed";
        break;
      case "changed-after-export":
        if (item.by !== "system") return wrong(item, "not by the add-on");
        break;
    }
  }
  if (stage !== period.stage)
    return `Week ${period.start} is ${period.stage}, but its history ends ${stage}.`;
}

const transitionsByAuthorisedPeople: Invariant = {
  name: "every stage transition is by an authorised person",
  async check({ lab }) {
    for (const period of await lab.periods()) {
      const problem = walk(period);
      if (problem) return problem;
    }
  },
};

const confirmedWeeksAreExported: Invariant = {
  name: "every confirmed week whose time did not change is exported, once",
  async check({ lab }) {
    for (const period of await lab.periods()) {
      if (period.stage === "confirmed")
        return `Week ${period.start} is still confirmed (${period.export?.status ?? "no export"}) after settling.`;
      if (period.stage === "exported" && lab.sink.commitsOf(period.start) !== 1)
        return `Week ${period.start} is exported, but the payroll system kept ${lab.sink.commitsOf(period.start)} batches.`;
    }
  },
};

/** Mostly someone allowed to do it, sometimes anyone, so refusals are tested too. */
function someone(world: World, allowed: readonly string[]) {
  return world.random.chance(0.75)
    ? world.random.pick(allowed)
    : world.random.pick(ACTORS);
}

async function current(world: World, start: string) {
  return (await world.lab.period(start))?.digest ?? STALE;
}

async function changeEntry(world: World, { deliver = true } = {}) {
  const { lab, random } = world;
  const candidates = lab
    .entries()
    .filter((entry) =>
      WEEKS.some((week) => entry.timeInterval.start.startsWith(week)),
    );
  const target = random.pick(candidates);
  const hours = random.pick([-1, 1, 2]);
  const moved = random.chance(0.15);
  world.note(`  ${moved ? "move" : "change"} ${target.id} by ${hours} h`);
  const shift = moved
    ? 7 * 24 * HOUR * (target.timeInterval.start.startsWith(WEEKS[0]) ? 1 : -1)
    : 0;
  const status = await lab.edit(
    target.id,
    (entry) => ({
      ...entry,
      timeInterval: {
        ...entry.timeInterval,
        start: new Date(
          Date.parse(entry.timeInterval.start) + shift,
        ).toISOString(),
        end: new Date(
          Date.parse(entry.timeInterval.end) + shift + hours * HOUR,
        ).toISOString(),
      },
    }),
    { deliver },
  );
  if (status !== undefined) world.note(`  delivery: ${status}`);
}

const steps: Step[] = [
  {
    name: "a person prepares a week",
    weight: 3,
    async run(world) {
      const who = someone(world, MANAGERS);
      const week = world.random.pick(WEEKS);
      const answer = await world.lab.act(who, "/actions/prepare", {
        period: week,
      });
      world.note(`  ${who} prepare ${week}: ${answer.status}`);
    },
  },
  {
    name: "a person approves a week",
    weight: 4,
    async run(world) {
      const who = someone(world, MANAGERS);
      const week = world.random.pick(WEEKS);
      const digest = world.random.chance(0.9)
        ? await current(world, week)
        : STALE;
      const answer = await world.lab.act(who, "/actions/approve", {
        period: week,
        digest,
      });
      world.note(`  ${who} approve ${week}: ${answer.status}`);
    },
  },
  {
    name: "a person confirms a week",
    weight: 4,
    async run(world) {
      const week = world.random.pick(WEEKS);
      const period = await world.lab.period(week);
      // Often the approver tries to confirm their own approval.
      const who =
        period?.approval && world.random.chance(0.4)
          ? period.approval.by
          : someone(world, OFFICERS);
      const answer = await world.lab.act(who, "/actions/confirm", {
        period: week,
        digest: await current(world, week),
      });
      world.note(`  ${who} confirm ${week}: ${answer.status}`);
    },
  },
  {
    name: "a person retries an export",
    weight: 1,
    async run(world) {
      const who = someone(world, OFFICERS);
      const week = world.random.pick(WEEKS);
      const answer = await world.lab.act(who, "/actions/retry", {
        period: week,
      });
      world.note(`  ${who} retry ${week}: ${answer.status}`);
    },
  },
  {
    name: "time changes and Clockify delivers the event",
    weight: 1,
    run: (world) => changeEntry(world),
  },
  {
    name: "time changes and the delivery is lost",
    weight: 0.5,
    run: (world) => changeEntry(world, { deliver: false }),
  },
  {
    name: "the payroll system misbehaves on its next batch",
    weight: 1.5,
    run(world) {
      const fault = world.random.pick<SinkFault>([
        "fail-before",
        "fail-after",
        "drop-after",
        "refuse",
      ]);
      world.note(`  sink: ${fault}`);
      world.lab.sink.faults.push(fault);
    },
  },
  {
    name: "Clockify rate-limits the next read",
    weight: 0.5,
    run(world) {
      world.lab.clock.inject({
        kind: "clockify-429",
        remaining: 1,
        retryAfter: 0,
      });
    },
  },
  {
    name: "the hourly check runs",
    weight: 1.5,
    run: (world) => world.lab.hourly(),
  },
  {
    name: "the process restarts",
    weight: 0.5,
    run: (world) => world.lab.restart(2 * HOUR),
  },
];

export const payrollInvariants: Suite = {
  invariants: [
    transitionsByAuthorisedPeople,
    exportedOncePerPeriod,
    exportedIsWhatWasApproved,
  ],
  settled: [approvedValueNeverChangesSilently, confirmedWeeksAreExported],
  steps,
  async setup({ lab }) {
    await lab.configure({ managers: MANAGERS, payroll: OFFICERS });
  },
  /** No more faults; the hourly check runs, and payroll retries any refused export. */
  async settle({ lab }) {
    lab.sink.faults.length = 0;
    await lab.hourly();
    for (const period of await lab.periods())
      if (period.stage === "confirmed" && period.export?.status === "refused")
        await lab.act(PAYROLL, "/actions/retry", { period: period.start });
    await lab.idle();
    await lab.hourly();
    await lab.hourly();
  },
};
