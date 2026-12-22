import { expect, it } from "vitest";
import { watchTraffic } from "../../create-clockify-addon/src/traffic.mjs";
import {
  countedDatabase,
  peopleCheck,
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
 * when that one is `free`. With `others`, each round also changes something that is not the job's work.
 */
async function verdict(
  rounds: (Run | Run[])[],
  { worked = true, free = false, others = false } = {},
) {
  const left = [...rounds];
  const limits: boolean[] = [];
  const written = new Set<string>();
  let stops = true;
  const check = await peopleCheck(
    [{ job: "store", worked }],
    async (jobs: unknown[]) => {
      limits.push(stops);
      return jobs.map(() => {
        const runs = [left.shift()!].flat();
        for (const { rows } of runs) if (rows) written.add(rows);
        return runs;
      });
    },
    {
      async withoutStop(act: () => Promise<unknown>) {
        stops = false;
        try {
          return await act();
        } finally {
          stops = true;
        }
      },
      done: async () => [...written, others && limits.length].join(),
    },
  );
  // Only a job that the kit stopped gets more rounds.
  expect(left).toEqual([]);
  expect(limits).toEqual(rounds.map((_, at) => !free || at < rounds.length - 1));
  return check;
}

it("fails a job of the add-on that sends more queries than D1 takes from one run", async () => {
  expect(await verdict([[run(3), run(1_000)]])).toMatchObject({ status: "pass" });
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
        /too many queries to D1: store \(1,203 queries .*the next runs do not do the rest/,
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
        /these jobs did not end within 20 runs, .*: store \(16,800 queries\)\. /,
      ),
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
    expect(message).toContain(`fail with 300: store (${reason})`);
    expect(status).toBe("fail");
  }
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

it("counts the queries of an add-on, and hides them from the kit on request", async () => {
  let sent = 0;
  let noted = 0;
  const send = async () => {
    sent++;
    return [];
  };
  const { db, withoutStop } = countedDatabase(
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
  expect(db.queries()).toBe(3);
  // An older SDK, whose database has no count of its queries, stops no job.
  expect(countedDatabase({ run: send, atomic: send }, () => 0).db).not.toHaveProperty("queries");
});
