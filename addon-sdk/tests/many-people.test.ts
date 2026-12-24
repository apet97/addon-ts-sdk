import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  dayWindow,
  defineAddon,
  defineProjection,
  job,
  json,
  teamManagers,
  timeEntriesIn,
  type AddonJobContext,
  type WithOutside,
} from "../src/define";
import { SCHEDULE_TICK_MS } from "../src/define/schedules";
import { sql, type SqlDatabase } from "../src/stores/sql";
import { openTwin } from "../src/testing";
import { countedD1 } from "./counted-d1";

/*
 * What the kit's work costs in a workspace of 300 people, when Clockify answers after 150 ms: time, requests to Clockify
 * and D1 queries.
 */
const HOUR = 3_600_000;
const PEOPLE = 300;
const ANSWER_MS = 150;
/** Clockify waits this long for an add-on's page. */
const PAGE_SECONDS = 30;
/**
 * Cloudflare ends an invocation of a Worker after 1,000 D1 queries, on the free plan. A request to Clockify costs one, so a
 * job has the other two thirds for its own work.
 */
const D1_QUERIES = PEOPLE + 40;
const window = dayWindow("2026-11-02", "2026-11-08");

const uses = ["users.list", "users.findUserTeamManagers", "timeEntries.listForUser"] as const;

const addon = defineAddon({
  key: "many-people",
  name: "Many people",
  baseUrl: "https://many.example",
  store: "d1",
  actions: (action) => ({
    entries: action({
      uses: ["users.list", "timeEntries.listForUser"],
      async handler(ctx) {
        const people: (string | undefined)[] = [];
        for await (const { userId } of timeEntriesIn(ctx.clockify, window, { types: ["REGULAR"] }))
          people.push(userId);
        return json({ people });
      },
    }),
  }),
  jobs: {
    report: job({
      every: "hour",
      concurrency: "one-per-job",
      uses,
      async run(ctx) {
        const began = ctx.now();
        const people = new Set<string>();
        for await (const { userId } of timeEntriesIn(ctx.clockify, window, { types: ["REGULAR"] }))
          people.add(userId);
        const read = ctx.now();
        const managersOf = await teamManagers(ctx.clockify);
        let managed = 0;
        for (const id of people) if (!(await managersOf(id)).standIn) managed++;
        return {
          people: people.size,
          managed,
          entriesMs: read - began,
          managersMs: ctx.now() - read,
        };
      },
    }),
  },
});

/** A copy of the entries of the last 35 days, which the kit fills and corrects in a job each hour. */
const worked = defineProjection({
  name: "worked",
  source: "timeEntries",
  running: false,
  since: { days: 35 },
});
const copied = defineAddon({
  key: "copied",
  name: "Copied",
  baseUrl: "https://copied.example",
  store: "d1",
  projections: [worked],
});

/** The add-on in a workspace where ten people manage 29 others each, and everybody has `each` entries in the week. */
async function crowd(compiled = addon, each = 1, people = PEOPLE) {
  const database = countedD1();
  const requests: string[] = [];
  const twin = await openTwin({
    addon: compiled,
    emulate: emulateAddon,
    emulator: { now: "2026-11-09T08:00:00.000Z", timeZone: "UTC" },
    env: { requestBudget: { shared: true } },
    database: async () => ({ db: database.db }),
    async transport(request, next) {
      requests.push(`${request.method} ${new URL(request.url).pathname}`);
      await new Promise((resolve) => setTimeout(resolve, ANSWER_MS));
      return next(request);
    },
  });
  onTestFinished(() => twin.close());
  const { state, workspaceId } = twin.clock;
  const { status } = await twin.user("POST", "/time-entries", {
    start: "2026-11-03T09:00:00Z",
    end: "2026-11-03T10:00:00Z",
    description: "Work",
  });
  expect(status).toBe(201);
  const sample = state.entries.at(-1)!;
  const id = (kind: string, index: number) => kind + String(index).padStart(23, "0");
  const known = state.users.map((user) => user.id);
  const other = state.users.at(-1)!;
  for (let index = known.length; index < people; index++) {
    const userId = id("a", index);
    known.push(userId);
    state.users.push({
      ...structuredClone(other),
      id: userId,
      name: `Person ${index}`,
      email: `person-${String(index).padStart(3, "0")}@example.invalid`,
      roles: [],
      memberships: [
        {
          userId,
          targetId: workspaceId,
          membershipType: "WORKSPACE",
          membershipStatus: "ACTIVE",
          hourlyRate: null,
          costRate: null,
        },
      ],
    });
  }
  for (let index = 0; index < 10; index++)
    state.users.at(-1 - index)!.roles = [
      {
        role: "TEAM_MANAGER",
        entities: known.slice(index * 29, index * 29 + 29).map((person) => ({
          id: person,
          name: "",
          membershipStatus: "ACTIVE",
          source: null,
        })),
      },
    ];
  for (const [index, userId] of known.entries())
    for (let entry = userId === sample.userId ? 1 : 0; entry < each; entry++)
      state.entries.push({ ...sample, id: id("e", index * each + entry), userId });
  /** What `work` cost. */
  async function cost<T>(work: () => Promise<T>) {
    const before = { at: twin.now(), requests: requests.length, queries: database.queries() };
    const result = await work();
    return {
      result,
      seconds: (twin.now() - before.at) / 1_000,
      requests: requests.length - before.requests,
      queries: database.queries() - before.queries,
    };
  }
  /** What the job that is due now costs. */
  const run = () => cost(() => twin.runSchedules({ at: twin.now() }));
  return { twin, known, database, requests, cost, run };
}

describe("a workspace of 300 people", { timeout: 120_000 }, () => {
  it("gets a page with everybody's entries in time", async () => {
    const { twin, cost } = await crowd();
    const { result, seconds, requests, queries } = await cost(() =>
      twin.call("/actions/entries", { method: "POST" }),
    );
    expect(result.status).toBe(200);
    expect(new Set((result.body as { people: string[] }).people).size).toBe(PEOPLE);
    expect(seconds).toBeLessThan(PAGE_SECONDS / 3);
    expect(requests).toBeLessThan(PEOPLE + 10);
    expect(queries).toBeLessThan(D1_QUERIES);
  });

  it("gets a report of everybody's entries and managers from one run of a job", async () => {
    const { twin, cost } = await crowd();
    const { result, requests, queries } = await cost(() => twin.runSchedules());
    expect(result[0]).toMatchObject({
      status: "succeeded",
      result: { people: PEOPLE, managed: 290 },
    });
    expect(requests).toBeLessThan(PEOPLE + 10);
    expect(queries).toBeLessThan(D1_QUERIES);
  });
});

describe("a copy of the time entries of 300 people", { timeout: 300_000 }, () => {
  const rows = (twin: { readonly db: SqlDatabase | undefined }) =>
    twin.db!.run(sql("SELECT id FROM worked WHERE gone = 0"));

  it.each([
    [1, 440],
    [100, 480],
  ])("with %i entries each takes one run and %i D1 queries at most", async (each, most) => {
    const { twin, run } = await crowd(copied, each);
    const entries = twin.clock.state.entries.length;
    expect(entries).toBeGreaterThanOrEqual(PEOPLE * each);
    const delivered = (await rows(twin)).length;
    const first = await run();
    expect(first.result).toEqual([
      {
        job: worked.job,
        status: "succeeded",
        result: { users: PEOPLE, entries, corrected: entries - delivered },
      },
    ]);
    expect(await rows(twin)).toHaveLength(entries);
    await twin.advance(HOUR);
    const next = await run();
    expect(next.result).toMatchObject([{ status: "succeeded", result: { entries, corrected: 0 } }]);
    for (const { seconds, requests, queries } of [first, next]) {
      expect(seconds).toBeLessThan(20);
      expect(requests).toBeLessThan(PEOPLE + 10);
      expect(queries).toBeLessThan(most);
    }
  });

  it("is complete after a first run that was cut off twice, and reads nobody again", async () => {
    const { twin, database, requests, run } = await crowd(copied);
    const entries = twin.clock.state.entries.length;
    const lists = () => requests.filter((request) => request.endsWith("/time-entries")).length;
    const before = lists();
    for (let cut = 1; cut <= 2; cut++) {
      database.invocation(D1_QUERIES / 2);
      await expect(run()).rejects.toThrow("Too many API requests");
      database.invocation();
      const stored = await rows(twin);
      expect(stored.length).toBeGreaterThan(cut * 80);
      expect(stored.length).toBeLessThan(cut * 150);
      await twin.advance(HOUR);
    }
    expect((await run()).result).toMatchObject([
      { status: "succeeded", result: { users: PEOPLE, entries } },
    ]);
    expect(await rows(twin)).toHaveLength(entries);
    // Each cut loses what was under way: the lists of the step that was not stored yet, and those read ahead of it.
    expect(lists() - before).toBeLessThan(PEOPLE + 2 * 24);
    // The next run begins with the first person again.
    await twin.advance(HOUR);
    const all = lists();
    await run();
    expect(lists() - all).toBe(PEOPLE);
  });

  it("of 1,200 people goes on at the next cron run, and none of them reaches the limit of D1", async () => {
    const people = 1_200;
    const { twin, database, requests, run } = await crowd(copied, 1, people);
    const entries = twin.clock.state.entries.length;
    const ends: string[] = [];
    while (ends.at(-1) !== "succeeded" && ends.length < 5) {
      database.invocation(1_000);
      const { result } = await run();
      ends.push(...result.map(({ status }) => status));
      await twin.advance(SCHEDULE_TICK_MS);
    }
    expect(ends).toEqual(["interrupted", "succeeded"]);
    expect(await rows(twin)).toHaveLength(entries);
    const lists = requests.filter((request) => request.endsWith("/time-entries")).length;
    expect(lists).toBeLessThan(people + 24 + 1);
    // It is complete, so it is due again after its hour and not at the next check.
    database.invocation(1_000);
    expect((await run()).result).toMatchObject([{ reason: "not-due" }]);
  });
});

const outside = {
  hook: { address: { typedBy: "ADMINS" }, sends: ["the hours of each person"] },
} as const;

describe("messages to many people", { timeout: 120_000 }, () => {
  /** An add-on whose hourly job brings each person one message, at the address that `path` gives. */
  async function mailing(people: number, path: (person: number) => string) {
    const d1 = countedD1();
    const twin = await openTwin({
      addon: defineAddon({
        key: "mailing",
        name: "Mailing",
        baseUrl: "https://mailing.example",
        store: "d1",
        outside,
        delivery: { lostAnswer: "leave" },
        jobs: {
          digest: job({
            every: "hour",
            concurrency: "one-per-job",
            async run(ctx) {
              const { deliver } = ctx as WithOutside<AddonJobContext, typeof outside>;
              const results: Record<string, number> = {};
              for (let person = 0; person < people; person++) {
                const { status } = await deliver("hook", {
                  id: `digest-${person}`,
                  to: `https://hooks.example.com${path(person)}`,
                  body: { person, hours: 7.5 },
                  // After one answer of 404 a message waits for a person.
                  maxSends: 1,
                });
                results[status] = (results[status] ?? 0) + 1;
              }
              return results;
            },
          }),
        },
      }),
      emulate: emulateAddon,
      emulator: { now: "2026-11-09T08:00:00.000Z", timeZone: "UTC" },
      database: async () => ({ db: d1.db }),
    });
    onTestFinished(() => twin.close());
    /** One run of the cron trigger, and what it cost. */
    async function check() {
      const before = d1.queries();
      d1.invocation(1_000);
      const runs = await twin.runSchedules({ at: twin.now() });
      const queries = d1.queries() - before;
      await twin.advance(SCHEDULE_TICK_MS);
      return { runs, queries };
    }
    return {
      twin,
      check,
      /** Cron runs until the job has gone through all messages. How each of them ended. */
      async finish() {
        const ends: string[] = [];
        while (ends.at(-1) !== "succeeded" && ends.length < 9)
          ends.push(...(await check()).runs.map(({ status }) => status));
        return ends;
      },
    };
  }

  it.each([
    [300, 2],
    [1_000, 4],
  ])("brings each of %i people one message in %i runs of a Worker", async (people, checks) => {
    const { twin, check, finish } = await mailing(people, () => "/all");
    expect(await finish()).toEqual([...Array<string>(checks - 1).fill("interrupted"), "succeeded"]);
    const sent = twin.outside.calls.map(({ headers }) => headers.get("idempotency-key"));
    expect(sent).toEqual(Array.from({ length: people }, (_, person) => `digest-${person}`));
    // An hour later it has nothing to send. The check costs 2 queries, the job 11, and all its messages 2.
    await twin.advance(HOUR);
    const { runs, queries } = await check();
    expect(runs).toMatchObject([{ status: "succeeded", result: { delivered: people } }]);
    expect(queries).toBe(15);
    expect(twin.outside.calls).toHaveLength(people);
  });

  it("spends no query on each of the messages that wait for a person", async () => {
    const people = 900;
    const { twin, check, finish } = await mailing(people, (person) =>
      person < people - 1 ? "/gone" : "/here",
    );
    twin.outside.answer = ({ path }) => (path === "/gone" ? 404 : 200);
    await finish();
    expect(twin.outside.calls).toHaveLength(people);
    await twin.advance(HOUR);
    const { runs, queries } = await check();
    expect(runs).toMatchObject([{ result: { waiting: people - 1, delivered: 1 } }]);
    expect(queries).toBe(15);
    expect(twin.outside.calls).toHaveLength(people);
  });
});
