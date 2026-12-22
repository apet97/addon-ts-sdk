import assert from "node:assert/strict";
import {
  defineInvariants,
  type AddonInvariant,
  type InvariantStep,
  type InvariantWorld,
} from "@apet97/clockify-addon-sdk/testing";
import { tokenCodec } from "../src/generated/codec.js";
import { batchId } from "../src/lib/destination.js";
import type { Period, Transition } from "../src/lib/periods.js";
import {
  MANAGER,
  MANAGER2,
  OUTSIDER,
  PAYROLL,
  WORKER,
  WORKER2,
  actAs,
  configure,
  entry,
  payrollTwin,
  stored,
  timeIn,
  type Sink,
  type SinkFault,
} from "./lab.js";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
type Weeks = readonly [string, string];

/**
 * The two pay weeks that ended last before an instant. A person can prepare only a week that has ended, and the
 * add-on reads Clockify's clock, which each run's seed sets, so the weeks with time follow that clock.
 */
function endedWeeks(now: number): Weeks {
  const day = Math.floor(now / DAY);
  // 1970-01-01 was a Thursday: day 0 is three days after a Monday.
  const monday = (day - ((day + 3) % 7)) * DAY;
  const named = (start: number) => new Date(start).toISOString().slice(0, 10);
  return [named(monday - 14 * DAY), named(monday - 7 * DAY)];
}

/** MANAGER2 is both a manager and a payroll officer, so the rule that an approver may not confirm is tested. */
const MANAGERS = [MANAGER, MANAGER2];
const OFFICERS = [PAYROLL, MANAGER2];
const ACTORS = [MANAGER, MANAGER2, PAYROLL, OUTSIDER];
const STALE = "0".repeat(64);

/** What the rules and steps use in one run: the people, the payroll system, the stored weeks and Clockify's time. */
function bench(world: InvariantWorld, sink: Sink) {
  const identity = { workspaceId: world.workspaceId, addonId: world.addonId };
  const records = stored(world.db, identity, () => world.app);
  const clock = world.clock as unknown as Parameters<typeof timeIn>[0] &
    Parameters<typeof actAs>[0];
  return {
    ...records,
    ...timeIn(clock),
    sink,
    identity,
    weeks: endedWeeks(world.clock.now()),
    /** A person's name in Clockify. Clockify's own records near its clock add the owner's time to a week. */
    nameOf: (userId: string) =>
      (world.clock.state.users as { id: string; name: string }[]).find(
        (user) => user.id === userId,
      )?.name,
    act: (userId: string, path: string, body?: Record<string, unknown>) =>
      actAs(clock, userId, path, body),
    /** Run the hourly jobs an hour later than the last run, and wait for the work they start. */
    async hourly() {
      await world.runSchedules();
      await records.idle();
    },
  };
}
type Lab = ReturnType<typeof bench>;

const benches = new WeakMap<InvariantWorld, Lab>();
function labOf(world: InvariantWorld): Lab {
  const lab = benches.get(world);
  assert.ok(lab, "The run is set up.");
  return lab;
}

/** One of the items, chosen by the run's seed. */
function pick<T>(world: InvariantWorld, items: readonly T[]): T {
  const item = world.random.pick(items);
  assert.ok(item !== undefined, "Pick from a non-empty list.");
  return item;
}

/** A pay week, computed here rather than by the add-on: Monday 00:00 UTC to the next Monday, the last day Sunday. */
function week(start: string) {
  const from = Date.parse(`${start}T00:00:00Z`);
  return {
    from,
    to: from + 7 * DAY,
    end: new Date(from + 6 * DAY).toISOString().slice(0, 10),
  };
}

/** Seconds per person in a week, computed from the twin's entries: the oracle, independent of the add-on. */
function twinSeconds(lab: Lab, start: string): Map<string, number> {
  const { from, to } = week(start);
  const seconds = new Map<string, number>();
  for (const entry of lab.entries()) {
    // Payroll pays work: a break adds nothing.
    if ((entry as { type?: string }).type === "BREAK") continue;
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

const approvedValueNeverChangesSilently: AddonInvariant = {
  name: "an approved value never changes silently",
  delivered: true,
  async check(world) {
    const lab = labOf(world);
    for (const period of await lab.periods()) {
      if (!["approved", "confirmed", "exported"].includes(period.stage))
        continue;
      if (period.changedAfterExport) continue;
      world.compared(1, "an approved week that nothing flags");
      const problem = sameTime(lab, period);
      if (problem) return problem;
    }
  },
};

/** The approval and the confirmation that cover a digest, in that order, from the week's history. */
function decisionsFor(period: Period, digest: string) {
  for (const [index, item] of period.history.entries()) {
    if (item.event !== "confirmed" || item.digest !== digest) continue;
    const approval = period.history
      .slice(0, index)
      .reverse()
      .find(
        (before) => before.event === "approved" && before.digest === digest,
      );
    if (approval) return { approvedBy: approval.by, confirmedBy: item.by };
  }
}

const BATCH_FIELDS = [
  "approvedBy",
  "batchId",
  "confirmedBy",
  "digest",
  "lines",
  "period",
  "workspaceId",
];
const LINE_FIELDS = ["name", "seconds", "userId"];
const keys = (value: unknown) =>
  value && typeof value === "object" ? Object.keys(value).sort().join() : "";

const exportedIsWhatWasApproved: AddonInvariant = {
  name: "an export carries exactly the lines a manager approved and payroll confirmed",
  async check(world) {
    const lab = labOf(world);
    const periods = new Map(
      (await lab.periods()).map((period) => [period.start, period]),
    );
    for (const sent of lab.sink.received) {
      world.compared(1, "a batch that the payroll system received");
      const { body } = sent;
      const at = `The batch for ${sent.start}`;
      if (keys(body) !== BATCH_FIELDS.join())
        return `${at} has the fields ${keys(body)}, not ${BATCH_FIELDS.join()}.`;
      const period = periods.get(sent.start);
      if (!period)
        return `A batch for ${sent.start} was sent without a stored week.`;
      const decisions = decisionsFor(period, sent.digest);
      if (!decisions)
        return `${at} carries lines that were not approved and confirmed.`;
      // Who approved and who confirmed is what the payroll system records for the four-eyes rule.
      for (const field of ["approvedBy", "confirmedBy"] as const)
        if (body[field] !== decisions[field])
          return `${at} names ${field} ${JSON.stringify(body[field])}, but the history says ${decisions[field]}.`;
      if (body.workspaceId !== lab.identity.workspaceId)
        return `${at} names workspace ${JSON.stringify(body.workspaceId)}.`;
      if (body.batchId !== sent.key)
        return `${at} has batchId ${JSON.stringify(body.batchId)}, but its Idempotency-Key is ${sent.key}.`;
      const expectedPeriod = {
        start: period.start,
        end: week(period.start).end,
      };
      if (JSON.stringify(body.period) !== JSON.stringify(expectedPeriod))
        return `${at} has period ${JSON.stringify(body.period)}, but the week is ${JSON.stringify(expectedPeriod)}.`;
      // Once a send is attempted the stored lines never change, so they are the approved lines the batch must carry.
      // Only a batch the payroll system refused (and did not keep) may be followed by a re-prepared week; its lines
      // were compared after the step that sent it, while they were still the week's.
      if (period.digest !== sent.digest) {
        if (!sent.committed) continue;
        return `${at} carries digest ${sent.digest}, but the week holds ${period.digest}.`;
      }
      const expected = period.lines.map(({ userId, name, seconds }) => ({
        userId,
        name,
        seconds,
      }));
      if (sent.lines.length !== expected.length)
        return `${at} carries ${sent.lines.length} lines, but ${expected.length} were approved.`;
      for (const [index, line] of expected.entries()) {
        const got = sent.lines[index]!;
        if (keys(got) !== LINE_FIELDS.join())
          return `${at} line ${index} has the fields ${keys(got)}.`;
        for (const field of ["userId", "name", "seconds"] as const)
          if (got[field] !== line[field])
            return `${at} line ${index} has ${field} ${JSON.stringify(got[field])}, but the approved line has ${JSON.stringify(line[field])}.`;
        // The name is the person's Clockify name, not one the add-on made up.
        if (got.name !== lab.nameOf(line.userId))
          return `${at} line ${index} names ${JSON.stringify(got.name)}, but Clockify calls ${line.userId} ${lab.nameOf(line.userId)}.`;
      }
    }
  },
};

const exportedOncePerPeriod: AddonInvariant = {
  name: "an export is sent once per period",
  async check(world) {
    const lab = labOf(world);
    for (const start of lab.weeks) {
      const commits = lab.sink.commitsOf(start);
      world.compared(commits, "a batch that the payroll system kept");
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

const transitionsByAuthorisedPeople: AddonInvariant = {
  name: "every stage transition is by an authorised person",
  async check(world) {
    const lab = labOf(world);
    for (const period of await lab.periods()) {
      world.compared(period.history.length, "a step of a week's approval");
      const problem = walk(period);
      if (problem) return problem;
    }
  },
};

const confirmedWeeksAreExported: AddonInvariant = {
  name: "every confirmed week whose time did not change is exported, once",
  async check(world) {
    const lab = labOf(world);
    for (const period of await lab.periods()) {
      world.compared(
        Number(["confirmed", "exported"].includes(period.stage)),
        "a week that payroll confirmed",
      );
      if (period.stage === "confirmed")
        return `Week ${period.start} is still confirmed (${period.export?.status ?? "no export"}) after settling.`;
      if (period.stage === "exported" && lab.sink.commitsOf(period.start) !== 1)
        return `Week ${period.start} is exported, but the payroll system kept ${lab.sink.commitsOf(period.start)} batches.`;
    }
  },
};

/** Mostly someone allowed to do it, sometimes anyone, so refusals are tested too. */
function someone(world: InvariantWorld, allowed: readonly string[]) {
  return world.random.chance(0.75) ? pick(world, allowed) : pick(world, ACTORS);
}

async function current(world: InvariantWorld, start: string) {
  return (await labOf(world).period(start))?.digest ?? STALE;
}

async function changeEntry(world: InvariantWorld, { deliver = true } = {}) {
  const lab = labOf(world);
  const candidates = lab
    .entries()
    .filter(
      (entry) =>
        !world.everyday(entry.id) &&
        lab.weeks.some((week) => entry.timeInterval.start.startsWith(week)) &&
        entry.timeInterval.end,
    );
  const target = pick(world, candidates);
  // 1.25 h leaves a week with a part hour, so a line rounded to whole hours differs from Clockify.
  const hours = pick(world, [-1, 1.25, 2]);
  const moved = world.random.chance(0.15);
  // A 2 h change also flips billable, which must not change the paid seconds. It draws nothing from the run's random
  // source, so the runs' other choices stay as they were.
  const billable = hours === 2 ? !target.billable : target.billable;
  world.note(
    `  ${moved ? "move" : "change"} ${target.id} by ${hours} h, billable=${billable}`,
  );
  const shift = moved
    ? 7 * DAY * (target.timeInterval.start.startsWith(lab.weeks[0]) ? 1 : -1)
    : 0;
  const status = await lab.edit(
    target.id,
    (entry) => ({
      ...entry,
      billable,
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

const steps: InvariantStep[] = [
  {
    name: "a person prepares a week",
    weight: 3,
    async run(world) {
      const who = someone(world, MANAGERS);
      const week = pick(world, labOf(world).weeks);
      const answer = await labOf(world).act(who, "/actions/prepare", {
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
      const week = pick(world, labOf(world).weeks);
      const digest = world.random.chance(0.9)
        ? await current(world, week)
        : STALE;
      const answer = await labOf(world).act(who, "/actions/approve", {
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
      const week = pick(world, labOf(world).weeks);
      const period = await labOf(world).period(week);
      // Often the approver tries to confirm their own approval.
      const who =
        period?.approval && world.random.chance(0.4)
          ? period.approval.by
          : someone(world, OFFICERS);
      const answer = await labOf(world).act(who, "/actions/confirm", {
        period: week,
        digest: await current(world, week),
      });
      world.note(`  ${who} confirm ${week}: ${answer.status}`);
    },
  },
  {
    // Without this the generator rarely reaches a second approval by the other manager after a change.
    name: "one manager approves, time changes, the other manager prepares and re-approves, and payroll confirms",
    weight: 1,
    async run(world) {
      const lab = labOf(world);
      const week = pick(world, labOf(world).weeks);
      const [first, second] = world.random.chance(0.5)
        ? [MANAGER, MANAGER2]
        : [MANAGER2, MANAGER];
      const step = async (who: string, path: string) => {
        const answer = await lab.act(
          who,
          path,
          path === "/actions/prepare"
            ? { period: week }
            : { period: week, digest: await current(world, week) },
        );
        world.note(`  ${who} ${path.slice(9)} ${week}: ${answer.status}`);
      };
      await step(first, "/actions/prepare");
      await lab.idle();
      await step(first, "/actions/approve");
      const target = lab
        .entries()
        .find(
          (entry) =>
            !world.everyday(entry.id) &&
            entry.timeInterval.start.startsWith(week),
        );
      if (!target) return;
      world.note(`  change ${target.id} by 1 h`);
      await lab.edit(target.id, (entry) => ({
        ...entry,
        timeInterval: {
          ...entry.timeInterval,
          end: new Date(
            Date.parse(entry.timeInterval.end) + HOUR,
          ).toISOString(),
        },
      }));
      await lab.idle();
      await step(second, "/actions/prepare");
      await lab.idle();
      await step(second, "/actions/approve");
      await step(PAYROLL, "/actions/confirm");
    },
  },
  {
    name: "a person retries an export",
    weight: 1,
    async run(world) {
      const who = someone(world, OFFICERS);
      const week = pick(world, labOf(world).weeks);
      const answer = await labOf(world).act(who, "/actions/retry", {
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
      const fault = pick<SinkFault>(world, [
        "fail-before",
        "fail-after",
        "drop-after",
        "refuse",
      ]);
      world.note(`  sink: ${fault}`);
      labOf(world).sink.faults.push(fault);
    },
  },
  {
    name: "Clockify rate-limits the next read",
    weight: 0.5,
    run(world) {
      world.clock.inject({
        kind: "clockify-429",
        remaining: 1,
        retryAfter: 0,
      });
    },
  },
  {
    name: "the hourly check runs",
    weight: 1.5,
    run: (world) => labOf(world).hourly(),
  },
  {
    name: "the process restarts",
    weight: 0.5,
    run: (world) => world.restart({ crash: true, laterMs: 2 * HOUR }),
  },
];

/** A timer still running from a day of the second week: it counts 0 seconds until it stops. */
function runningEntry(weeks: Weeks) {
  const made = entry(WORKER, weeks[1], 4, 1);
  return {
    ...made,
    timeInterval: { start: made.timeInterval.start, end: null, duration: null },
  } as unknown as typeof made;
}

/**
 * Time just inside each end of both weeks: from Monday 00:30 UTC and from Sunday 23:30 UTC. Clockify reads the bounds
 * of an entry list in the installing user's time zone, so a week sent as two UTC instants loses the Monday entry west
 * of UTC and the Sunday entry east of it.
 */
function edgeEntries(weeks: Weeks) {
  return weeks.flatMap((week) => [
    entry(WORKER, week, 0, 6, true, 0.5),
    entry(WORKER2, week, 6, 0.5, true, 23.5),
  ]);
}

/** The payroll suite, exporting to `sink`. Each run starts with an empty payroll system. */
export function payrollInvariants(sink: Sink) {
  return defineInvariants({
    emulator: (_seed, drawn) => {
      const weeks = endedWeeks(Date.parse(drawn.now));
      return payrollTwin([runningEntry(weeks), ...edgeEntries(weeks)], weeks);
    },
    env: {
      variables: { OUTSIDE_LOCAL_ORIGIN: sink.origin },
      codec: tokenCodec(
        Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString(
          "base64",
        ),
      ),
    },
    invariants: [
      transitionsByAuthorisedPeople,
      exportedOncePerPeriod,
      exportedIsWhatWasApproved,
    ],
    settled: [approvedValueNeverChangesSilently, confirmedWeeksAreExported],
    // Each step waits for the work it started before the rules are checked.
    steps: steps.map((step) => ({
      ...step,
      async run(world: InvariantWorld) {
        await step.run(world);
        await labOf(world).idle();
      },
    })),
    async setup(world) {
      sink.received.length = 0;
      sink.committed.clear();
      sink.faults.length = 0;
      benches.set(world, bench(world, sink));
      await configure(
        world.clock as unknown as Parameters<typeof configure>[0],
        {
          managers: MANAGERS,
          payroll: OFFICERS,
          destination: sink.url,
        },
      );
    },
    /** No more faults; the hourly check runs, and payroll retries any refused export. */
    async settle(world) {
      const lab = labOf(world);
      lab.sink.faults.length = 0;
      await lab.hourly();
      for (const period of await lab.periods())
        if (period.stage === "confirmed" && period.export?.status === "refused")
          await lab.act(PAYROLL, "/actions/retry", { period: period.start });
      await lab.idle();
      await lab.hourly();
      await lab.hourly();
    },
    length: 24,
  });
}
