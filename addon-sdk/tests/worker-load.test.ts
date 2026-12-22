import { expect, it } from "vitest";
import { watchTraffic } from "../../create-clockify-addon/src/traffic.mjs";
import { countedDatabase, peopleCheck } from "../../create-clockify-addon/src/worker-load.mjs";
import { JobFenceError } from "../src/jobs";

interface Run {
  queries: number;
  calls: [];
  status: string;
  reason?: string;
  atLimit?: boolean;
}
const run = (queries: number): Run => ({ queries, calls: [], status: "succeeded" });
/** A run that the kit stopped before the limit of D1. */
const stopped = (queries = 840): Run => ({
  ...run(queries),
  status: "failed",
  reason: "query-limit",
  atLimit: true,
});
/** A round in which a job did not start. */
const none: Run[] = [];

/** What a job does that the kit stops each time. */
const sixStopped = Array.from({ length: 6 }, () => stopped());

/** The verdict about the job `store`, with what it does in each round of work. The kit can stop it in the first six. */
async function verdict(rounds: (Run | Run[])[], worked = true) {
  const left = [...rounds];
  const limits: boolean[] = [];
  let stops = true;
  const check = await peopleCheck(
    [{ job: "store", worked }],
    async (jobs: unknown[]) => {
      limits.push(stops);
      return jobs.map(() => [left.shift()!].flat());
    },
    async (act: () => Promise<unknown>) => {
      stops = false;
      try {
        return await act();
      } finally {
        stops = true;
      }
    },
  );
  // Only a job that the kit stopped gets more rounds.
  expect(left).toEqual([]);
  expect(limits).toEqual(rounds.map((_, at) => at < 6));
  return check;
}

it("fails a job of the add-on that sends more queries than D1 takes from one run", async () => {
  expect(await verdict([[run(3), run(1_000)]])).toMatchObject({ status: "pass" });
  expect(await verdict([[run(3), run(1_001)]])).toMatchObject({
    status: "fail",
    message: expect.stringContaining("too many queries to D1: store (1,001 queries and "),
  });
});

it("passes a job that the kit stops when its next runs do the rest", async () => {
  for (const rounds of [
    [stopped(), run(73)],
    [...sixStopped.slice(1), run(600)],
  ]) {
    const { status, message } = await verdict(rounds);
    expect(message).toMatch(
      / The most: store \(840 queries .* their next runs did the rest: store\.$/,
    );
    expect(status).toBe("pass");
  }
});

it("fails a job that six runs do not end, and says how many queries it needs", async () => {
  expect(await verdict([...sixStopped, run(1_203)])).toMatchObject({
    status: "fail",
    message: expect.stringMatching(
      /too many queries to D1: store \(1,203 queries .*the next runs do not do the rest/,
    ),
  });
  // Nothing starts it again, so nothing does the rest.
  expect(await verdict([stopped(), ...sixStopped.map(() => none)])).toMatchObject({
    status: "fail",
  });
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
  expect(await verdict([broken], false)).toMatchObject({ status: "pass" });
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
