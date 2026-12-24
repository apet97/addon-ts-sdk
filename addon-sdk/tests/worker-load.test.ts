import { expect, it, onTestFinished, vi } from "vitest";
import { watchTraffic } from "../../create-clockify-addon/src/traffic.mjs";
import {
  countedDatabase,
  dayStep,
  peopleCheck,
  weekHours,
  weekStep,
  workDone,
} from "../../create-clockify-addon/src/worker-load.mjs";
import { JobFenceError } from "../src/jobs";

interface Run {
  queries: number;
  calls: [];
  status: string;
  /** The rows that the run writes. */
  rows?: string;
  reason?: string;
  atLimit?: boolean;
}
const run = (queries: number): Run => ({ queries, calls: [], status: "succeeded" });
/** A run that the kit stopped before the limit of D1. */
const stopped = (rows = "", queries = 840): Run => ({
  ...run(queries),
  status: "failed",
  rows,
  reason: "query-limit",
  atLimit: true,
});
/** So many runs that the kit stopped. Each writes the rows behind those of the one before. */
const parts = (count: number) =>
  Array.from({ length: count }, (_, part) => stopped(`part ${part + 1}`));
/** A round in which a job did not start. */
const none: Run[] = [];

/**
 * The verdict about the job `store`, with what it does in each round of work. The kit cannot stop it in the last round
 * when that one is `free`. With `others`, each round also changes something that is not the job's work. `large` holds
 * the rounds in which the kit stops the job as early as in a workspace of 2,000 people.
 */
async function verdict(
  rounds: (Run | Run[])[],
  {
    worked = true,
    free = false,
    others = false,
    large = [],
  }: { worked?: boolean; free?: boolean; others?: boolean; large?: (Run | Run[])[] } = {},
) {
  const left = [...rounds, ...large];
  const limits: boolean[] = [];
  const sizes: number[] = [];
  let size = 1;
  const written = new Set<string>();
  let stops = true;
  const check = await peopleCheck(
    [{ job: "store", worked }],
    async (jobs: unknown[]) => {
      limits.push(stops);
      sizes.push(size);
      return jobs.map(() => {
        const runs = [left.shift()!].flat();
        for (const { rows } of runs) if (rows) written.add(rows);
        return runs;
      });
    },
    {
      // The job has no schedule.
      week: undefined,
      async withoutStop(act: () => Promise<unknown>) {
        stops = false;
        try {
          return await act();
        } finally {
          stops = true;
        }
      },
      async asIf(times: number, act: () => Promise<unknown>) {
        size = times;
        try {
          return await act();
        } finally {
          size = 1;
        }
      },
      done: async () => [...written, others && limits.length].join(),
    },
  );
  // Only a job that the kit stopped gets more rounds.
  expect(left).toEqual([]);
  expect(limits).toEqual([...rounds, ...large].map((_, at) => !free || at < rounds.length - 1));
  expect(sizes).toEqual([...rounds.map(() => 1), ...large.map(() => 2_000 / 300)]);
  return check;
}

it("fails a job of the add-on that sends more queries than D1 takes from one run", async () => {
  expect(await verdict([[run(3), run(1_000)]], { large: [run(1_000)] })).toMatchObject({
    status: "pass",
  });
  expect(await verdict([[run(3), run(1_001)]])).toMatchObject({
    status: "fail",
    message: expect.stringContaining("too many queries to D1: store (1,001 queries and "),
  });
});

it("passes a job that the kit stops when its next runs do the rest, however many it needs", async () => {
  for (const count of [2, 9, 20]) {
    const { status, message } = await verdict([...parts(count - 1), run(73)]);
    expect(message).toMatch(/ The most: store \(840 queries /);
    expect(message).toContain(` their next runs did the rest: store (${count} runs).`);
    expect(status).toBe("pass");
  }
});

it("fails a job at once when a run does the same rows again, and says how many queries it needs", async () => {
  for (const rounds of [
    [stopped("part 1"), stopped("part 1")],
    // It stores nothing before its end.
    [stopped(), stopped()],
    [...parts(3), stopped("part 3")],
  ])
    expect(await verdict([...rounds, run(1_203)], { free: true })).toMatchObject({
      status: "fail",
      message: expect.stringMatching(
        /too many queries to D1: store \(1,203 queries .*\. Cloudflare ends a Worker after 1,000 on the free plan, .*the next runs do not do the rest/,
      ),
    });
});

it("fails a job that nothing starts again after the kit stopped it, also when something else goes on", async () => {
  for (const others of [false, true])
    expect(await verdict([stopped("part 1"), none, none], { free: true, others })).toMatchObject({
      status: "fail",
      message: expect.stringContaining("the next runs do not do the rest"),
    });
});

it("ends with a job that does something new in each run and has no end, and says how far it came", async () => {
  const runs = parts(20);
  // The schedules can start a job twice in one round.
  const pairs = Array.from({ length: 10 }, (_, pair) => runs.slice(2 * pair, 2 * pair + 2));
  for (const rounds of [runs, pairs])
    expect(await verdict(rounds)).toMatchObject({
      status: "fail",
      message: expect.stringMatching(
        /these jobs did not end within 20 runs, .*: store \(16,800 queries\)\. .* 1,000 queries that Cloudflare allows on the free plan, /,
      ),
    });
});

it("warns about a job that fits with 300 people and never ends with 2,000", async () => {
  const early = (rows = "") => stopped(rows, 128);
  for (const large of [
    [early(), early()],
    [early("part 1"), early("part 1")],
    // Nothing starts it again.
    [early("part 1"), none],
  ])
    expect(await verdict([run(318)], { large })).toMatchObject({
      status: "warn",
      message: expect.stringMatching(
        /^In a workspace with 2,000 people these jobs would not come to their end: store \(318 queries and 0 requests with 300\)\. .* 1,000 queries that Cloudflare allows on the free plan, /,
      ),
    });
});

it("passes a job that would need more runs with 2,000 people, and does not ask about one that is small or goes on", async () => {
  const early = [1, 2, 3].map((part) => stopped(`part ${part}`, 128));
  // The last one sends all its queries itself, so the kit does not stop it.
  const whole = stopped("", 302);
  for (const large of [[run(20)], [...early, run(20)], [whole, whole]])
    expect(await verdict([run(318)], { large })).toMatchObject({ status: "pass" });
  expect(await verdict([run(149)])).toMatchObject({ status: "pass" });
});

/**
 * The verdict about a job with little to do now, and `runAt(step)` at each step of the week. A step takes `ms`. `runAt`
 * also gets how many starts have followed that step.
 */
async function weekVerdict(ms: number, runAt: (step: number, follows: number) => Run) {
  let now = 0;
  const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
  onTestFinished(() => clock.mockRestore());
  const steps: number[] = [];
  let follows = 0;
  const monday = Date.UTC(2026, 10, 9);
  const check = await peopleCheck(
    [{ job: "store", worked: true }],
    // The first round, and each round after a stop, in which the job does the same again.
    async () => [[steps.length ? runAt(steps.at(-1)!, follows) : run(3)]],
    {
      week: {
        steps: 168,
        unit: "hour",
        now: () => monday + steps.at(-1)! * 25 * 3_600_000,
        async next(step: number) {
          steps.push(step);
          follows = 0;
          now += ms;
          return [[runAt(step, follows)]];
        },
        async follow() {
          now += ms;
          return [[runAt(steps.at(-1)!, ++follows)]];
        },
      },
      withoutStop: (act: () => Promise<unknown>) => act(),
      asIf: async () => undefined,
      done: async () => "",
    },
  );
  return { ...check, steps };
}

it("follows the schedules through a week, and fails a job that has too much to do on one day of it", async () => {
  const quiet = await weekVerdict(1, (step) => run(step === 167 ? 335 : 17));
  expect(quiet).toMatchObject({
    status: "pass",
    message: expect.stringMatching(/ The most: store \(335 .* at each hour of a week\.$/),
  });
  expect(quiet.steps).toEqual(Array.from({ length: 168 }, (_, step) => step));
  expect(await weekVerdict(1, (step) => (step === 5 ? stopped() : run(17)))).toMatchObject({
    status: "fail",
    message: expect.stringContaining("the next runs do not do the rest"),
    steps: [0, 1, 2, 3, 4, 5],
  });
  const broken = { ...run(40), status: "failed", reason: "too many SQL variables" };
  expect(await weekVerdict(1, (step) => (step === 5 ? broken : run(17)))).toMatchObject({
    status: "fail",
    message: expect.stringMatching(
      /fail with 300: store \(too many SQL variables\) on Saturday at 05:00 UTC\. D1 takes at most 100 parameters/,
    ),
  });
  const own = { ...broken, reason: "No rate for Ann" };
  expect(await weekVerdict(1, (step) => (step === 5 ? own : run(17)))).toMatchObject({
    status: "fail",
    message:
      "These jobs work with a few people and fail with 300: store (No rate for Ann) on Saturday at 05:00 UTC.",
  });
});

it("tries 2,000 people at the hour of the week at which a job has its work, or says that it could not", async () => {
  const time = vi.spyOn(performance, "now").mockReturnValue(0);
  onTestFinished(() => time.mockRestore());
  const monday = Date.UTC(2026, 10, 9);
  const hourMs = 3_600_000;
  const week = 168 * hourMs;
  /** The verdict about two jobs. `report` has its work at one hour, and later it does it `again` or has done it. */
  const checked = async (again: boolean) => {
    let now = monday;
    let large = false;
    const work = () => {
      const due = (now - monday) % week === 9 * hourMs && (again || now < monday + week);
      return large && due ? stopped("", 128) : run(due ? 304 : 2);
    };
    const start = async (at: number) => {
      now = at;
      return [[run(1)], [work()]];
    };
    return peopleCheck(
      ["other", "report"].map((job) => ({ job, worked: true })),
      async (jobs: { job: string }[]) => jobs.map(({ job }) => [job === "other" ? run(1) : work()]),
      {
        week: {
          steps: 168,
          unit: "hour",
          now: () => now,
          next: (step: number) => start(monday + (step + 1) * hourMs),
          again: (at: number) => start(at + week),
          follow: () => start(now + hourMs / 60),
        },
        withoutStop: (act: () => Promise<unknown>) => act(),
        async asIf(times: number, act: () => Promise<unknown>) {
          expect(times).toBe(2_000 / 300);
          large = true;
          await act();
        },
        done: async () => "",
      },
    );
  };
  expect(await checked(true)).toMatchObject({
    status: "warn",
    message: expect.stringContaining("would not come to their end: report (304 queries"),
  });
  expect(await checked(false)).toMatchObject({
    status: "pass",
    message: expect.stringContaining(
      "did not try these with 2,000 people, because they had little to do when it started them once more: report.",
    ),
  });
});

it("ends the week when its time is up, and says how many hours it saw", async () => {
  const { status, message, steps } = await weekVerdict(4_000, () => run(300));
  expect(status).toBe("pass");
  expect(message).toContain(
    " The schedules ran at 7 of the 168 hours of a week, because this check takes at most 30 seconds for them.",
  );
  // The first run sends more than the one before the week, so the job starts once more on that day.
  expect(steps).toHaveLength(7);
  // The first seven steps are the seven days, so the day with too much work is among them.
  expect(await weekVerdict(4_000, (step) => (step === 6 ? stopped() : run(300)))).toMatchObject({
    status: "fail",
  });
});

it("walks through a week in an order that meets each day first, and the hours of work before the others", () => {
  const thursday = Date.UTC(2026, 11, 24, 10, 20);
  const starts = Array.from({ length: weekHours }, (_, step) => new Date(weekStep(step, thursday)));
  expect(starts[0]!.toISOString()).toBe("2026-12-28T09:00:00.000Z");
  const hourOfWeek = (at: Date) => at.getUTCDay() * 24 + at.getUTCHours();
  expect(new Set(starts.map(hourOfWeek)).size).toBe(168);
  // The clock only goes ahead, also from a Monday.
  for (const [at, start] of starts.entries())
    if (at) expect(+start).toBeGreaterThan(+starts[at - 1]!);
  for (const now of [Date.UTC(2026, 11, 28), Date.UTC(2026, 11, 27, 23, 59)])
    expect(weekStep(0, now)).toBeGreaterThan(now);
  expect(starts.slice(0, 7).map((at) => at.getUTCDay())).toEqual([1, 2, 3, 4, 5, 6, 0]);
});

it("sees each day of the week with a job that runs once a day, whatever the hour is at which the walk begins", () => {
  const thursday = Date.UTC(2026, 11, 24, 0, 10);
  const hourMs = 3_600_000;
  for (let hour = 0; hour < 24; hour++) {
    const now = thursday + hour * hourMs;
    const starts = Array.from({ length: 7 }, (_, step) => dayStep(step, now));
    const days = new Set(starts.map((at) => new Date(at).getUTCDay()));
    expect(days.size, `from ${hour}:10`).toBe(7);
    // A run that went on for some minutes began later, and its job is due a day after that.
    for (const [at, start] of starts.entries())
      expect(start - (at ? starts[at - 1]! : now)).toBeGreaterThanOrEqual(25 * hourMs);
  }
});

it("starts a job again at once while its runs send clearly more, so it finds the heaviest one of a morning", async () => {
  // On the first day, each run of the morning has more to do than the one before, up to the fourth.
  const morning = [114, 187, 335, 335];
  const { status, message, steps } = await weekVerdict(1, (step, follows) =>
    run(step ? 17 : (morning[follows] ?? 0)),
  );
  expect(message).toContain(" The most: store (335 queries ");
  expect(status).toBe("pass");
  expect(steps).toHaveLength(168);
  // A run that goes over the limit is found there too.
  expect(
    await weekVerdict(1, (step, follows) =>
      step || follows < 2 ? run(17 + follows * 9) : stopped(),
    ),
  ).toMatchObject({ status: "fail", steps: [0] });
  // One more query in each run is no reason to start it again and again.
  let starts = 0;
  const slow = await weekVerdict(100, () => run(200 + starts++));
  expect(slow.steps).toHaveLength(168);
});

it("warns when the time was up before the walk saw each day of the week", async () => {
  expect(await weekVerdict(5_000, () => run(17))).toMatchObject({
    status: "warn",
    message: expect.stringContaining("The schedules ran at 5 of the 168 hours of a week"),
  });
});

it("tells what the jobs have done, and not when or how often they did it", async () => {
  const start = Date.UTC(2026, 10, 9);
  let now = start;
  const state = { timeEntries: [{ id: "e1", description: "" }] };
  const tables: Record<string, object[]> = { clockify_job_receipts: [], people: [] };
  const db = {
    dialect: "d1",
    run: async ({ sql }: { sql: string }) =>
      sql.includes("sqlite_master")
        ? Object.keys(tables).map((name) => ({ name }))
        : tables[/"(.+)"/.exec(sql)![1]!]!,
  };
  /** A run at this time that stores Ann, and how far it came. */
  async function after(minutes: number, reached: number) {
    now = start + minutes * 60_000;
    tables.clockify_job_receipts!.push({ id: `run-${minutes}` });
    // The clock of the add-on is a little ahead.
    const at = now + minutes;
    const value = JSON.stringify({ at: new Date(at).toISOString() });
    tables.people = [{ name: "Ann", seen_at: at, value, revision: minutes }];
    tables.people.push({ reached, day: new Date(reached).toISOString() });
    return workDone(db, { now: () => now, state }, start);
  }
  const first = await after(5, start - 2);
  expect(await after(10, start - 2)).toBe(first);
  // A time that is older than the runs is no time of a write, but tells how far the job came.
  expect(await after(15, start - 1)).not.toBe(first);
  state.timeEntries[0]!.description = "Support";
  expect(await after(20, start - 2)).not.toBe(first);
});

it("fails a job that breaks only with many people, also behind the place where the kit stopped it", async () => {
  const reason = "D1_ERROR: too many SQL variables";
  const broken = { ...run(40), status: "failed", reason };
  for (const rounds of [[broken], [stopped(), broken]]) {
    const { status, message } = await verdict(rounds);
    // These runs have no time of the week.
    expect(message).toContain(`fail with 300: store (${reason}). D1 takes at most 100 parameters`);
    expect(status).toBe("fail");
  }
  expect(await verdict([{ ...broken, reason: "No rate for Ann" }])).toMatchObject({
    status: "fail",
    message: "These jobs work with a few people and fail with 300: store (No rate for Ann).",
  });
  // One that failed before, with few people, is a finding of jobs.work.
  expect(await verdict([broken], { worked: false })).toMatchObject({ status: "pass" });
});

it("knows a run that the kit stopped, also when the Clockify client wraps that error", async () => {
  const traffic = watchTraffic(
    () => [],
    () => true,
  );
  for (const error of [
    new JobFenceError("query-limit"),
    new Error("The request failed.", { cause: new JobFenceError("query-limit") }),
    new JobFenceError("lost-lease"),
    new Error("query-limit"),
  ])
    await traffic.job("store", () => Promise.reject(error), "workspace").catch(() => undefined);
  expect(traffic.jobs.map(({ atLimit }: Run) => atLimit)).toEqual([true, true, false, false]);
});

it("counts the queries of an add-on, and hides them from the kit or gives it more of them on request", async () => {
  let sent = 0;
  let noted = 0;
  const send = async () => {
    sent++;
    return [];
  };
  const { db, withoutStop, asIf } = countedDatabase(
    { dialect: "d1", run: send, atomic: send, queries: () => sent },
    () => noted++,
  );
  await db.run();
  await db.atomic();
  expect([noted, db.queries()]).toEqual([2, 2]);
  await withoutStop(async () => {
    await db.run();
    expect([noted, db.queries()]).toEqual([3, 0]);
  });
  await asIf(2, async () => expect(db.queries()).toBe(6));
  expect(db.queries()).toBe(3);
  // An older SDK, whose database has no count of its queries, stops no job.
  expect(countedDatabase({ run: send, atomic: send }, () => 0).db).not.toHaveProperty("queries");
});
