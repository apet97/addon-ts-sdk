import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import { describe, expect, it, onTestFinished } from "vitest";
import { defineAddon, job, json, stopTimer, writeOnce, type HandlerContext } from "../src/define";
import { createSqliteDatabase } from "../src/stores/sqlite";
import { openTwin } from "../src/testing";

/*
 * The start of a timer ends the one that runs, and a stop ends whichever runs. In the pause after a rate limit the person
 * can start another one. So nothing sends these writes again without a look at what runs then.
 */
const ADDON = "Of the add-on";
const FIRST = "Of the person";
const NEXT = "The person's next one";
const uses = [
  "timeEntries.create",
  "timeEntries.listForUser",
  "timeEntries.updateForUser",
] as const;
interface Context {
  readonly clockify: HandlerContext<(typeof uses)[number]>["clockify"];
  readonly userId: string;
  now(): number;
}

/** Clockify stores whole seconds. */
const iso = (at: number) => new Date(Math.floor(at / 1000) * 1000).toISOString();
const running = async ({ clockify, userId }: Context) =>
  (await clockify.timeEntries.listForUser({ userId, "in-progress": true })).at(0);

const WORKS = {
  start: ({ clockify, now }: Context) =>
    clockify.timeEntries.create({ start: iso(now()), description: ADDON }),
  startOnce: (ctx: Context) => writeOnce(() => WORKS.start(ctx)),
  startWhenNoneRuns: (ctx: Context) =>
    writeOnce(() => WORKS.start(ctx), {
      read: async () => ((await running(ctx)) ? undefined : "none runs"),
    }),
  finished: ({ clockify, now }: Context) =>
    writeOnce(() =>
      clockify.timeEntries.create({
        start: iso(now() - 3_600_000),
        end: iso(now()),
        description: ADDON,
      }),
    ),
  stop: ({ clockify, userId, now }: Context) =>
    clockify.timeEntries.updateForUser({ userId, end: iso(now()) }),
  stopTimer: async (ctx: Context) =>
    stopTimer(ctx.clockify, (await running(ctx)) as never, { end: ctx.now() }),
};
type Work = keyof typeof WORKS;

/** What the add-on tells: how a helper ended, and the message of its error. */
const told = (result: object) => {
  const { status, sends, attempts, error } = result as Record<string, unknown>;
  return { status, sends, attempts, ...(error instanceof Error && { message: error.message }) };
};

const addon = defineAddon({
  key: "unnamed-record",
  name: "Unnamed record",
  baseUrl: "https://unnamed.example",
  store: "sqlite",
  actions: (action) => ({
    work: action({
      uses,
      handler: async (ctx) => json(told(await WORKS[ctx.query.work as Work](ctx))),
    }),
    later: action({
      async handler(ctx) {
        await ctx.jobs.start("stop", { subjectId: ctx.userId });
        return json({ subjectId: ctx.userId });
      },
    }),
  }),
  jobs: {
    stop: job({
      uses,
      run: async (ctx) => told(await WORKS.stopTimer({ ...ctx, userId: ctx.subjectId })),
    }),
  },
});

const READ =
  "The running timer can be another one now: read it before you send the write again, or give writeOnce a `read` that does.";

/** Clockify's answer to the first writes: a rate limit, or no connection. */
type Answer = { readonly wait: number } | "unreachable";

/** With `timer`, a timer of the person runs for an hour. `pause` is what they do after each refused write. */
async function open(
  answers: readonly Answer[],
  { timer = false, pause }: { timer?: boolean; pause?: "starts a timer" } = {},
) {
  let sends = 0;
  const start = async (at: number, description: string) => {
    const reply = await twin.user("POST", "/time-entries", { start: iso(at), description });
    expect(reply).toMatchObject({ status: 201 });
  };
  const twin = await openTwin({
    addon,
    emulate: emulateAddon,
    emulator: { now: "2026-11-02T08:00:00.000Z" },
    async database() {
      const db = createSqliteDatabase(":memory:");
      return { db, close: () => db.close() };
    },
    async transport(request, next) {
      if (request.method === "GET") return next(request);
      const answer = answers.at(sends++);
      if (!answer) return next(request);
      if (pause) await start(twin.now(), NEXT);
      if (answer === "unreachable")
        throw Object.assign(new TypeError("fetch failed"), {
          cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }),
        });
      return Response.json(
        { code: 429, message: "Too many requests" },
        { status: 429, headers: { "retry-after": String(answer.wait) } },
      );
    },
  });
  onTestFinished(() => twin.close());
  if (timer) await start(twin.now() - 3_600_000, FIRST);
  return {
    twin,
    async run(work: Work) {
      const { status, body } = await twin.call(`/actions/work?work=${work}`, { method: "POST" });
      return { status, body, sends };
    },
    sends: () => sends,
    runs: () =>
      (twin.clock.state.entries as { description: string; timeInterval: { end: string | null } }[])
        .filter(({ timeInterval }) => !timeInterval.end)
        .map(({ description }) => description),
  };
}

describe("a write that does not name the record that it changes", { timeout: 60_000 }, () => {
  it.each(["start", "stop"] as const)(
    "is sent once after a rate limit, and the person's new timer runs on: %s",
    async (work) => {
      const { twin, run, runs } = await open([{ wait: 2 }], {
        timer: true,
        pause: "starts a timer",
      });
      expect(await run(work)).toEqual({
        status: 503,
        body: { error: "Clockify received too many requests. Try again in 2 seconds." },
        sends: 1,
      });
      expect(runs()).toEqual([NEXT]);
      expect(twin.errors).toEqual([expect.stringContaining(`Nothing was applied. ${READ}`)]);
    },
  );

  it("is not repeated by writeOnce without a read, which says so", async () => {
    const limited = await open([{ wait: 2 }], { pause: "starts a timer" });
    expect(await limited.run("startOnce")).toEqual({
      status: 200,
      body: { status: "rate-limited", sends: 1, message: expect.stringContaining(READ) },
      sends: 1,
    });
    expect(limited.runs()).toEqual([NEXT]);

    const unreachable = await open(["unreachable"], { pause: "starts a timer" });
    expect(await unreachable.run("startOnce")).toMatchObject({
      body: { status: "not-sent", attempts: 1 },
      sends: 1,
    });
    expect(unreachable.runs()).toEqual([NEXT]);
  });

  it.each([{ wait: 2 }, "unreachable"] as const)(
    "is repeated by writeOnce with a read, but not when the read finds another timer (%j)",
    async (answer) => {
      const alone = await open([answer, answer]);
      expect(await alone.run("startWhenNoneRuns")).toMatchObject({
        body: { status: "applied" },
        sends: 3,
      });
      expect(alone.runs()).toEqual([ADDON]);

      const met = await open([answer], { pause: "starts a timer" });
      expect(await met.run("startWhenNoneRuns")).toMatchObject({
        body: { status: "not-needed" },
        sends: 1,
      });
      expect(met.runs()).toEqual([NEXT]);
    },
  );

  it("ends with the refusal when the wait does not fit, also with a read", async () => {
    const { run } = await open([{ wait: 30 }]);
    expect(await run("startWhenNoneRuns")).toMatchObject({
      body: { status: "rate-limited", sends: 1 },
      sends: 1,
    });
  });

  it("does not stop the other timer through stopTimer, and stops the one that still runs", async () => {
    const switched = await open([{ wait: 2 }], { timer: true, pause: "starts a timer" });
    expect(await switched.run("stopTimer")).toMatchObject({
      body: { status: "not-running" },
      sends: 1,
    });
    expect(switched.runs()).toEqual([NEXT]);

    const same = await open([{ wait: 2 }], { timer: true });
    expect(await same.run("stopTimer")).toMatchObject({ body: { status: "stopped" }, sends: 2 });
    expect(same.runs()).toEqual([]);
  });

  it("waits in a job as long as Clockify asks, and looks again", async () => {
    const { twin, sends, runs } = await open([{ wait: 30 }], { timer: true });
    const { body } = await twin.call("/actions/later", { method: "POST" });
    expect(await twin.finished(body.subjectId)).toBe("succeeded");
    expect(sends()).toBe(2);
    expect(runs()).toEqual([]);
  });

  it("is another write when it creates an entry with an end, which is sent again", async () => {
    for (const answer of [{ wait: 2 }, "unreachable"] as const) {
      const { run, runs } = await open([answer], { timer: true });
      expect(await run("finished")).toMatchObject({ body: { status: "applied" }, sends: 2 });
      expect(runs()).toEqual([FIRST]);
    }
  });
});
