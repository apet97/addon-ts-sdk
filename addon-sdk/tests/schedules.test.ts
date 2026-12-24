import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { action, defineAddon, job, type CompiledAddon, type RuntimeEnv } from "../src/define";
import { AddonInstance } from "../src/define/instance";
import { JOB_LEASE_EXPIRY_MARGIN_MS } from "../src/define/jobs";
import {
  JOB_PERIOD_MS,
  SCHEDULE_CLOCK_STEP_MS,
  SCHEDULE_TICK_MS,
  type JobPeriod,
  type ScheduleOutcome,
} from "../src/define/schedules";
import { jobLifecycle } from "../src/jobs/lifecycle";
import { serve } from "../src/runtime/node";
import { worker } from "../src/runtime/worker";
import { DatabaseSync } from "node:sqlite";
import {
  createD1Database,
  type D1DatabaseLike,
  type D1PreparedStatementLike,
} from "../src/stores/d1";
import { sql, type SqlDatabase, type SqlRow, type SqlValue } from "../src/stores/sql";
import { createSqliteDatabase } from "../src/stores/sqlite";
import { generateTestKeys } from "../src/testing";

const base = { key: "weekly-summary", name: "Weekly summary", baseUrl: "https://summary.example" };
const parentOrigin = "https://app.clockify.me";
const env = { CLOCKIFY_PARENT_ORIGIN: parentOrigin, PUBLIC_BASE_URL: base.baseUrl };
const start = Date.parse("2026-12-16T12:00:00Z");

function sqlite() {
  const db = createSqliteDatabase(":memory:");
  onTestFinished(() => db.close());
  return db;
}

function d1(): D1DatabaseLike {
  const db = new DatabaseSync(":memory:");
  onTestFinished(() => db.close());
  const statement = (query: string, params: SqlValue[] = []): D1PreparedStatementLike => ({
    bind: (...next) => statement(query, next),
    all: async () => ({ results: db.prepare(query).all(...params) as SqlRow[] }),
  });
  return {
    prepare: (query) => statement(query),
    async batch(statements) {
      db.exec("BEGIN");
      try {
        const results = [];
        for (const item of statements) results.push(await item.all());
        db.exec("COMMIT");
        return results;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  };
}

function summaryAddon(run: () => unknown = () => "done", store: "sqlite" | "d1" = "sqlite") {
  const reads: string[] = [];
  const addon = defineAddon({
    ...base,
    store,
    jobs: {
      report: job({
        every: "hour",
        concurrency: "one-per-job",
        uses: ["workspaces.get"],
        async run(ctx) {
          reads.push(String((await ctx.clockify.workspaces.get()).id));
          return run();
        },
      }),
      manual: job({ run: () => "manual" }),
    },
  });
  return { addon, reads };
}

async function installed(addon: CompiledAddon, options: RuntimeEnv = {}) {
  const { manifest } = await addon.compile();
  const emulator = emulateAddon({ manifest, handler: (request) => addon.fetchHandler(request) });
  const app = await addon.ready({
    parentOrigin,
    publicKey: emulator.publicKeyPem,
    fetch: emulator.fetch,
    db: sqlite(),
    ...options,
  });
  onTestFinished(async () => {
    await app.shutdown();
    await emulator.close();
  });
  expect((await emulator.sendLifecycle("INSTALLED")).status).toBe(204);
  return { app, emulator };
}

function latch() {
  let release!: () => void;
  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { ready, release };
}

function summary(outcomes: readonly ScheduleOutcome[]) {
  return outcomes.map((outcome) => [
    outcome.job,
    outcome.status,
    outcome.status === "started" ? "" : outcome.reason,
  ]);
}

async function settle(outcomes: readonly ScheduleOutcome[]) {
  return Promise.all(
    outcomes.flatMap((outcome) => (outcome.status === "started" ? [outcome.completion] : [])),
  );
}

describe("scheduled jobs", () => {
  it("refuses a period, a missing run method and a state table that cannot start again", () => {
    const run = () => undefined;
    const define = (spec: object) => () =>
      defineAddon({ ...base, store: "sqlite", jobs: { report: spec as never } }).compile({
        operations: [],
      });
    expect(define({ every: "week", run })).toThrow(
      "Job report: use one of these periods for every: minute, 5 minutes, 10 minutes, 15 minutes, 20 minutes, 30 minutes, hour, day.",
    );
    expect(
      define({
        every: "day",
        run,
        states: {
          states: ["open", "busy", "done", "bad", "stopped"],
          initial: "open",
          open: ["open", "busy"],
          moves: {
            open: ["busy"],
            busy: ["done", "bad", "stopped"],
            done: [],
            bad: [],
            stopped: [],
          },
          kinds: {
            once: {
              from: ["open"],
              running: "busy",
              succeeded: "done",
              failed: "bad",
              interrupted: "stopped",
            },
          },
        },
      }),
    ).toThrow(
      "Job report: kind once must also start from done, bad, stopped to run on a schedule.",
    );
    expect(define({ every: "hour", states: undefined })).toThrow(
      "Missing run method for job report.",
    );
  });

  it("starts a due job once per period for each active installation, with the installation token", async () => {
    const { addon, reads } = summaryAddon();
    const { app, emulator } = await installed(addon);
    expect(app.schedules).toEqual([{ job: "report", every: "hour" }]);
    const first = await app.runSchedules({ now: start });
    expect(summary(first)).toEqual([["report", "started", ""]]);
    expect(first[0]).toMatchObject({
      workspaceId: emulator.workspaceId,
      addonId: emulator.addonId,
    });
    expect(await settle(first)).toMatchObject([{ status: "succeeded", result: "done" }]);
    expect(reads).toEqual([emulator.workspaceId]);
    const due = start + JOB_PERIOD_MS.hour - SCHEDULE_CLOCK_STEP_MS;
    expect(summary(await app.runSchedules({ now: due - 1 }))).toEqual([
      ["report", "skipped", "not-due"],
    ]);
    const again = await app.runSchedules({ now: due });
    expect(summary(again)).toEqual([["report", "started", ""]]);
    await settle(again);
    expect(reads).toHaveLength(2);
  });

  it("counts the next period from the run when a check names a time to come", async () => {
    let clock = start;
    const { addon } = summaryAddon();
    const { app } = await installed(addon, { now: () => clock });
    const ahead = await app.runSchedules({ now: start + JOB_PERIOD_MS.day });
    expect(summary(ahead)).toEqual([["report", "started", ""]]);
    await settle(ahead);
    clock += JOB_PERIOD_MS.hour;
    const next = await app.runSchedules({ now: clock });
    expect(summary(next)).toEqual([["report", "started", ""]]);
    await settle(next);
  });

  it("counts from the start of the last run when its receipt names no check, as after an update", async () => {
    let clock = start;
    const { addon } = summaryAddon();
    const db = sqlite();
    const { app } = await installed(addon, { db, now: () => clock });
    await settle(await app.runSchedules({ now: clock }));
    await db.run(sql("UPDATE clockify_job_receipts SET scheduled_at = NULL"));
    clock += JOB_PERIOD_MS.hour - SCHEDULE_TICK_MS;
    expect(summary(await app.runSchedules({ now: clock }))).toEqual([
      ["report", "skipped", "not-due"],
    ]);
    clock += SCHEDULE_TICK_MS;
    const next = await app.runSchedules({ now: clock });
    expect(summary(next)).toEqual([["report", "started", ""]]);
    await settle(next);
  });

  /** Check for due jobs as both runtimes do, every 5 minutes unless `tickMs` says it, and give the minute of each start. */
  async function startsOf(
    every: JobPeriod,
    hours: number,
    runMs: number,
    lateMs = () => 0,
    tickMs: number = SCHEDULE_TICK_MS,
  ) {
    let clock = start;
    const starts: number[] = [];
    const addon = defineAddon({
      ...base,
      store: "sqlite",
      jobs: {
        watch: job({
          every,
          run(ctx) {
            starts.push((ctx.now() - start) / 60_000);
            clock += runMs;
          },
        }),
      },
    });
    const { app } = await installed(addon, {
      now: () => clock,
      jobOptions: { autoRenew: false, leaseMs: JOB_PERIOD_MS.day },
    });
    for (let tick = 0; tick * tickMs < hours * JOB_PERIOD_MS.hour; tick++) {
      clock = Math.max(clock, start + tick * tickMs + lateMs());
      await settle(await app.runSchedules());
    }
    return starts.map(Math.round);
  }

  it("counts a period from the start of the last run, so an hourly job starts every hour", async () => {
    expect(await startsOf("hour", 5, 90_000)).toEqual([0, 60, 120, 180, 240]);
  });

  it.each([
    ["5 minutes", 5],
    ["10 minutes", 10],
    ["15 minutes", 15],
    ["20 minutes", 20],
    ["30 minutes", 30],
  ] as const)(
    "keeps a period of %s when each check comes up to 40 s late",
    async (every, length) => {
      const late = [0, 40_000, 5_000, 0, 25_000, 1_000];
      let tick = 0;
      const starts = await startsOf(every, 2, 2_000, () => late[tick++ % late.length]!);
      expect(starts.map((minute) => Math.round(minute / 5) * 5)).toEqual(
        Array.from({ length: 120 / length }, (_, run) => run * length),
      );
    },
  );

  it("starts a job of every minute at each check, also when a check comes up to 25 s late", async () => {
    const late = [0, 25_000, 5_000];
    let tick = 0;
    const starts = await startsOf("minute", 0.1, 2_000, () => late[tick++ % 3]!, 60_000);
    expect(starts).toHaveLength(6);
    // A check without its time can come early by half of a period, and not by more.
    expect(await startsOf("minute", 0.1, 100, undefined, 20_000)).toHaveLength(9);
  });

  it("starts the next run at the first check after a run that took longer than its period", async () => {
    expect(await startsOf("5 minutes", 0.5, 7 * 60_000)).toEqual([0, 7, 14, 21, 28, 35]);
  });

  it("skips a running job and inactive or removed installations", async () => {
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { addon } = summaryAddon(() => blocked);
    let clock = start;
    const { app, emulator } = await installed(addon, {
      now: () => clock,
      jobOptions: { leaseMs: 2 * JOB_PERIOD_MS.day },
    });
    const first = await app.runSchedules();
    expect(summary(first)).toEqual([["report", "started", ""]]);
    clock += JOB_PERIOD_MS.day;
    expect(summary(await app.runSchedules())).toEqual([["report", "skipped", "running"]]);
    release();
    await settle(first);
    clock += JOB_PERIOD_MS.day;
    expect((await emulator.sendLifecycle("STATUS_CHANGED", { status: "INACTIVE" })).status).toBe(
      204,
    );
    expect(await app.runSchedules()).toEqual([]);
    expect((await emulator.sendLifecycle("STATUS_CHANGED", { status: "ACTIVE" })).status).toBe(204);
    const resumed = await app.runSchedules();
    expect(summary(resumed)).toEqual([["report", "started", ""]]);
    await settle(resumed);
    expect((await emulator.sendLifecycle("DELETED")).status).toBe(204);
    clock += JOB_PERIOD_MS.day;
    expect(await app.runSchedules()).toEqual([]);
  });

  it.each(["before", "after"] as const)(
    "runs a job once per period when two processes share a store and one pauses %s its start lookup",
    async (when) => {
      let runs = 0;
      const addon = defineAddon({
        ...base,
        store: "sqlite",
        jobs: { report: job({ every: "hour", run: () => (runs += 1) }) },
      });
      const shared = sqlite();
      let clock = start;
      const { app: first, emulator } = await installed(addon, { db: shared, now: () => clock });
      let pause = { found: false, reached: latch(), resume: latch() };
      async function hold() {
        pause.reached.release();
        await pause.resume.ready;
      }
      const paused: SqlDatabase = {
        ...shared,
        async run(statement) {
          const lookup =
            !pause.found &&
            statement.sql.startsWith("SELECT kind, generation FROM clockify_job_subjects");
          if (lookup) pause.found = true;
          if (lookup && when === "before") await hold();
          const rows = await shared.run(statement);
          if (lookup && when === "after") await hold();
          return rows;
        },
      };
      const second = await addon.instantiate({
        parentOrigin,
        publicKey: emulator.publicKeyPem,
        fetch: emulator.fetch,
        db: paused,
        now: () => clock,
      });
      onTestFinished(() => second.shutdown());
      for (const period of [0, 1]) {
        clock = start + period * JOB_PERIOD_MS.hour;
        pause = { found: false, reached: latch(), resume: latch() };
        const late = second.runSchedules();
        await pause.reached.ready;
        const early = await first.runSchedules();
        await settle(early);
        pause.resume.release();
        const outcomes = await late;
        await settle(outcomes);
        expect([summary(early), summary(outcomes)]).toEqual([
          [["report", "started", ""]],
          [["report", "skipped", "started-elsewhere"]],
        ]);
        expect(runs).toBe(period + 1);
      }
    },
  );

  it("gives 40 workspaces one run each from two processes, and starts after a stop with those that waited longest", async () => {
    let clock = start;
    const order: string[] = [];
    let stop = () => {};
    const addon = defineAddon({
      ...base,
      store: "sqlite",
      jobs: {
        report: job({
          every: "hour",
          async run({ workspaceId }) {
            order.push(workspaceId);
            if (order.length === 10) stop();
            await new Promise((done) => setTimeout(done, 2));
          },
        }),
      },
    });
    const shared = {
      db: sqlite(),
      now: () => clock,
      jobOptions: { maxConcurrentJobs: 2 },
    };
    const { app: first, emulator } = await installed(addon, shared);
    const boot = async () => {
      const app = await addon.instantiate({
        parentOrigin,
        publicKey: emulator.publicKeyPem,
        fetch: emulator.fetch,
        ...shared,
      });
      onTestFinished(() => app.shutdown());
      return app;
    };
    const second = await boot();
    const { installations } = first.stores;
    const { workspaceId, addonId } = emulator;
    const installation = (await installations.load(workspaceId, addonId))!;
    const workspaces = [workspaceId];
    for (let index = 10; index < 49; index++) {
      const id = `f${index}`;
      workspaces.push(id);
      await installations.save({ ...installation, workspaceId: id });
    }
    const check = async (...processes: readonly AddonInstance[]) => {
      order.length = 0;
      const outcomes = await Promise.all(processes.map((app) => app.runSchedules({ now: clock })));
      await settle(outcomes.flat());
      return [...order];
    };
    expect((await check(first, second)).sort()).toEqual([...workspaces].sort());
    // An hour later one of them stops in the middle of its check, before the other one has made its own.
    clock += JOB_PERIOD_MS.hour;
    stop = () => void first.shutdown();
    const served = await check(first);
    stop = () => {};
    expect(served.length).toBeGreaterThanOrEqual(10);
    expect(served.length).toBeLessThan(13);
    clock += JOB_PERIOD_MS.hour;
    const next = await check(await boot());
    expect(next).toHaveLength(workspaces.length);
    expect(next.slice(0, -served.length).filter((id) => served.includes(id))).toEqual([]);
  });

  it("leaves half of the places to the jobs that people start while a check goes through all workspaces", async () => {
    const gates: ReturnType<typeof latch>[] = [];
    const starts: Promise<string>[] = [];
    const addon = defineAddon({
      ...base,
      store: "sqlite",
      jobs: {
        report: job({
          every: "hour",
          async run() {
            const gate = latch();
            gates.push(gate);
            await gate.ready;
          },
        }),
        manual: job({ run: () => "manual" }),
      },
      actions: {
        press: action({
          async handler({ jobs }) {
            const started = await jobs.start("manual");
            starts.push(Promise.resolve(started.status === "refused" ? started.reason : "started"));
            return { status: started.status };
          },
        }),
      },
    });
    const { app, emulator } = await installed(addon);
    const { installations } = app.stores;
    const installation = (await installations.load(emulator.workspaceId, emulator.addonId))!;
    for (let index = 10; index < 15; index++)
      await installations.save({ ...installation, workspaceId: `f${index}` });
    const check = app.runSchedules();
    let ended = 0;
    // Each time one run ends, the check starts the next one, and a person can still start a job.
    for (; ended < 6; ended++) {
      const running = Math.min(ended + 2, 6);
      await vi.waitFor(() => expect(gates).toHaveLength(running));
      await emulator.sendFromComponent("/actions/press", { method: "POST", body: {} });
      expect(gates).toHaveLength(running);
      gates[ended]!.release();
    }
    const outcomes = await check;
    expect(outcomes.map(({ status }) => status)).toEqual(Array(6).fill("started"));
    await settle(outcomes);
    expect(await Promise.all(starts)).toEqual(Array(6).fill("started"));
  });

  it("counts a scheduled run that only waits neither as one of all places nor as one of the half", async () => {
    const places = jobLifecycle(4, 0);
    const reserve = (id: string, scheduled = false) =>
      places.reserve(id, Promise.resolve(), scheduled);
    expect(["a", "b", "c"].map((id) => reserve(id, true))).toEqual([
      "reserved",
      "reserved",
      "too-many-jobs",
    ]);
    const wait = latch();
    let resumed = false;
    const paused = places.pause("a", wait.ready).then(() => (resumed = true));
    expect(reserve("c", true)).toBe("reserved");
    wait.release();
    await new Promise((done) => setTimeout(done));
    // Two places are free, but they are for the jobs that people start.
    expect(resumed).toBe(false);
    expect([reserve("d"), reserve("e"), reserve("f")]).toEqual([
      "reserved",
      "reserved",
      "too-many-jobs",
    ]);
    places.release("b");
    await paused;
    expect(reserve("g", true)).toBe("too-many-jobs");
    // The only place of a process serves both.
    const one = jobLifecycle(1, 0);
    expect(one.reserve("a", Promise.resolve(), true)).toBe("reserved");
    expect(one.reserve("b", Promise.resolve())).toBe("too-many-jobs");
  });

  async function restartWithinLease(
    restart: { readonly jobOptions?: RuntimeEnv["jobOptions"]; readonly pinned?: boolean } = {},
  ) {
    const holder = latch();
    const imports: Promise<unknown>[] = [];
    let runs = 0;
    const addon = defineAddon({
      ...base,
      store: "sqlite",
      jobs: {
        import: job({
          async run() {
            runs += 1;
            if (runs === 1) await holder.ready;
            return runs;
          },
        }),
        resume: job({
          every: "hour",
          async run(ctx) {
            const seen = restart.pinned ? await ctx.jobs.status("csv") : undefined;
            const started = await ctx.jobs.start("import", {
              subjectId: "csv",
              expectedRevision: seen?.revision,
            });
            if (started.status === "started") imports.push(started.completion);
            return started.status;
          },
        }),
      },
    });
    const shared = sqlite();
    let clock = start;
    const remaining = 90_000;
    const { app: stopped, emulator } = await installed(addon, {
      db: shared,
      now: () => clock,
      jobOptions: { autoRenew: false, leaseMs: JOB_PERIOD_MS.hour + remaining },
    });
    await settle(await stopped.runSchedules());
    clock += JOB_PERIOD_MS.hour;
    const restarted = await addon.instantiate({
      parentOrigin,
      publicKey: emulator.publicKeyPem,
      fetch: emulator.fetch,
      db: shared,
      now: () => clock,
      jobOptions: restart.jobOptions,
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(async () => {
      holder.release();
      vi.useRealTimers();
      await restarted.shutdown();
    });
    const [resume] = await settle(await restarted.runSchedules());
    expect(resume).toMatchObject({ status: "succeeded", result: "refused" });
    return {
      remaining,
      runs: () => runs,
      async finish() {
        holder.release();
        await imports[0];
      },
      async advance(ms: number) {
        clock += ms;
        await vi.advanceTimersByTimeAsync(ms);
        for (let turn = 0; turn < 10; turn++) await new Promise((next) => setImmediate(next));
      },
    };
  }

  it("resumes a job right after the lease of a stopped process expires, not at the next period", async () => {
    const restart = await restartWithinLease();
    await restart.advance(restart.remaining);
    expect(restart.runs()).toBe(1);
    await restart.advance(JOB_LEASE_EXPIRY_MARGIN_MS);
    await vi.waitFor(() => expect(restart.runs()).toBe(2));
  });

  it.each([
    ["the process that held its lease finished the run", {}, true],
    ["the refused start names a revision", { pinned: true }, false],
    ["the runtime renews no leases on a timer", { jobOptions: { autoRenew: false } }, false],
  ])("does not start a job again when %s", async (_, options, finish) => {
    const restart = await restartWithinLease(options);
    if (finish) await restart.finish();
    await restart.advance(restart.remaining + JOB_LEASE_EXPIRY_MARGIN_MS);
    expect(restart.runs()).toBe(1);
  });

  it("runs on the Node timer unless the application selects manual scheduling", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const local = { ...env, PORT: "0", DATABASE_PATH: ":memory:", ALLOW_EPHEMERAL_STORAGE: "true" };
    for (const schedule of ["timer", "manual"] as const) {
      const { addon, reads } = summaryAddon();
      const { manifest } = await addon.compile();
      let url = "";
      const emulator = emulateAddon({
        manifest,
        handler: (request) => fetch(url + new URL(request.url).pathname, request),
      });
      const running = await serve(addon, {
        env: local,
        publicKey: emulator.publicKeyPem,
        fetch: emulator.fetch,
        schedule,
      });
      url = running.url;
      onTestFinished(async () => {
        await running.close();
        await emulator.close();
      });
      expect((await emulator.sendLifecycle("INSTALLED")).status).toBe(204);
      const spy = vi.spyOn(running.addon, "runSchedules");
      await vi.advanceTimersByTimeAsync(SCHEDULE_TICK_MS);
      expect(spy).toHaveBeenCalledTimes(schedule === "timer" ? 1 : 0);
      if (schedule === "timer") {
        await settle(await spy.mock.results[0]!.value);
        expect(reads).toEqual([emulator.workspaceId]);
      }
      await running.close();
      await vi.advanceTimersByTimeAsync(SCHEDULE_TICK_MS);
      expect(spy).toHaveBeenCalledTimes(schedule === "timer" ? 1 : 0);
    }
  });

  it("checks each minute on Node only when a job has a period of a minute", async () => {
    const { pem } = await generateTestKeys();
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"], now: start });
    onTestFinished(() => void vi.useRealTimers());
    const checksOf = async (every: JobPeriod) => {
      const addon = defineAddon({
        ...base,
        store: "sqlite",
        jobs: { daily: job({ every: "day", run() {} }), watch: job({ every, run() {} }) },
      });
      const running = await serve(addon, { env, listener: false, db: sqlite(), publicKey: pem });
      const spy = vi.spyOn(running.addon, "runSchedules").mockResolvedValue([]);
      for (let minute = 0; minute < 10; minute++) await vi.advanceTimersByTimeAsync(60_000);
      await running.close();
      return spy.mock.calls.length;
    };
    expect(await checksOf("minute")).toBe(10);
    expect(await checksOf("hour")).toBe(2);
  });

  it("makes a check that the Node timer missed right after the check that took so long", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"], now: start });
    const { addon } = summaryAddon();
    const { pem } = await generateTestKeys();
    const running = await serve(addon, { env, listener: false, db: sqlite(), publicKey: pem });
    onTestFinished(async () => {
      vi.useRealTimers();
      await running.close();
    });
    const times: number[] = [];
    const first = latch();
    vi.spyOn(running.addon, "runSchedules").mockImplementation(async ({ now } = {}) => {
      times.push((now! - start) / SCHEDULE_TICK_MS);
      if (times.length === 1) await first.ready;
      return [];
    });
    await vi.advanceTimersByTimeAsync(3.5 * SCHEDULE_TICK_MS);
    expect(times).toEqual([1]);
    first.release();
    // It counts from the time at which the timer asked for it, so the periods stay in step with the timer.
    await vi.advanceTimersByTimeAsync(1);
    expect(times).toEqual([1, 3]);
    await vi.advanceTimersByTimeAsync(SCHEDULE_TICK_MS);
    expect(times).toEqual([1, 3, 4]);
  });

  /**
   * When two Node processes on one database start a 5-minute job in an hour, in seconds. Each process checks every five
   * minutes from its own start. The first one runs the job, and the checks of the second one come `beforeMs` before those
   * of the first.
   */
  async function startsOfTwoProcesses(beforeMs: number, clockAheadMs: number) {
    const starts: number[] = [];
    const addon = defineAddon({
      ...base,
      store: "sqlite",
      jobs: {
        watch: job({ every: "5 minutes", run: () => void starts.push(Date.now() - start) }),
      },
    });
    const db = sqlite();
    const { manifest } = await addon.compile();
    const checks = vi.spyOn(AddonInstance.prototype, "runSchedules");
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"], now: start });
    const processes: Awaited<ReturnType<typeof serve>>[] = [];
    const emulator = emulateAddon({
      manifest,
      handler: (request) => processes[0]!.addon.fetchHandler(request),
    });
    onTestFinished(async () => {
      vi.useRealTimers();
      checks.mockRestore();
      for (const process of processes) await process.close();
      await emulator.close();
    });
    const boot = async (now: () => number) => {
      const options = { env, listener: false, db, publicKey: emulator.publicKeyPem, now };
      processes.push(await serve(addon, options));
    };
    /** Let the time pass, then wait for the check that came at its end. */
    const wait = async (ms: number) => {
      await vi.advanceTimersByTimeAsync(ms);
      for (const { value } of checks.mock.results.splice(0)) await settle(await value);
    };
    await boot(() => Date.now());
    expect((await emulator.sendLifecycle("INSTALLED")).status).toBe(204);
    await wait(SCHEDULE_TICK_MS);
    await wait(SCHEDULE_TICK_MS - beforeMs);
    await boot(() => Date.now() + clockAheadMs);
    for (let round = 0; round < 10; round++) {
      await wait(beforeMs);
      await wait(SCHEDULE_TICK_MS - beforeMs);
    }
    return starts.map((ms) => ms / 1_000);
  }

  it.each([50, 30, 5])(
    "keeps a full period between two starts when another process checks %s s earlier",
    async (seconds) => {
      expect(await startsOfTwoProcesses(seconds * 1_000, 0)).toEqual(
        Array.from({ length: 11 }, (_, run) => (run + 1) * 300),
      );
    },
  );

  it.each([
    ["starts a job early only by as much as the clocks of two machines differ", 4, 296],
    ["starts nothing early when the check comes earlier than the clocks differ", 50, 300],
  ])("%s", async (_, seconds, gap) => {
    const starts = await startsOfTwoProcesses(seconds * 1_000, 6_000);
    expect(starts.slice(0, 4)).toEqual([300, 300 + gap, 600 + gap, 900 + gap]);
  });

  it("starts a daily job once a day for a year in two processes, and keeps a week of receipts", async () => {
    let clock = start;
    const starts: number[] = [];
    const addon = defineAddon({
      ...base,
      store: "sqlite",
      jobs: { watch: job({ every: "day", run: (ctx) => void starts.push(ctx.now()) }) },
    });
    const db = sqlite();
    const { app: first, emulator } = await installed(addon, { db, now: () => clock });
    const second = await addon.instantiate({
      parentOrigin,
      publicKey: emulator.publicKeyPem,
      fetch: emulator.fetch,
      db,
      now: () => clock,
    });
    onTestFinished(() => second.shutdown());
    const days = Array.from({ length: 365 }, (_, day) => start + day * JOB_PERIOD_MS.day);
    for (const day of days) {
      clock = day;
      const checks = [first, second].map((app) => app.runSchedules({ now: day }));
      await settle((await Promise.all(checks)).flat());
    }
    expect(starts).toEqual(days);
    const [stored] = await db.run(sql("SELECT COUNT(*) AS receipts FROM clockify_job_receipts"));
    expect(stored).toEqual({ receipts: 8 });
  });

  it("counts a period in a Worker from the minute for which the cron trigger was planned", async () => {
    let clock = start;
    const addon = defineAddon({
      ...base,
      store: "d1",
      jobs: { watch: job({ every: "hour", run: () => "done" }) },
    });
    const { manifest } = await addon.compile();
    const emulator = emulateAddon({ manifest, handler: (request) => app.fetch(request, env) });
    onTestFinished(() => emulator.close());
    const app = worker(addon, {
      db: createD1Database(d1()),
      publicKey: emulator.publicKeyPem,
      fetch: emulator.fetch,
      now: () => clock,
    });
    expect((await emulator.sendLifecycle("INSTALLED")).status).toBe(204);
    /** How many jobs a trigger starts that names the first time and runs at the second, in seconds after the start. */
    async function trigger(planned: number, runs: number) {
      clock = start + runs * 1_000;
      const tasks: Promise<unknown>[] = [];
      await app.scheduled({ scheduledTime: start + planned * 1_000 }, env, {
        waitUntil: (task) => tasks.push(task),
      });
      await Promise.all(tasks);
      return tasks.length;
    }
    expect(await trigger(0, 40)).toBe(1);
    // Almost an hour has passed on the clock, because this trigger runs late.
    expect(await trigger(3_300, 3_595)).toBe(0);
    // A trigger can name a second in its minute. The next one, an hour later, still finds the job due.
    expect(await trigger(3_642, 3_643)).toBe(1);
    expect(await trigger(7_201, 7_202)).toBe(1);
  });

  it("checks on the Node timer for a set-up that has not finished when no job has a period", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    onTestFinished(() => void vi.useRealTimers());
    const jobs = { setup: job({ run: () => undefined }) };
    for (const [definition, checks] of [
      [{ onInstalled: { start: "setup" }, jobs }, 1],
      [{ jobs }, 0],
    ] as const) {
      const addon = defineAddon({ ...base, store: "sqlite", ...definition });
      const { publicKeyPem: publicKey, close } = emulateAddon({
        manifest: (await addon.compile()).manifest,
        handler: () => new Response(),
      });
      const running = await serve(addon, { env, listener: false, db: sqlite(), publicKey });
      onTestFinished(async () => {
        await running.close();
        await close();
      });
      const spy = vi.spyOn(running.addon, "runSchedules");
      await vi.advanceTimersByTimeAsync(SCHEDULE_TICK_MS);
      expect(spy).toHaveBeenCalledTimes(checks);
    }
  });

  it("runs from a Worker cron trigger and keeps each started job alive with waitUntil", async () => {
    const { addon, reads } = summaryAddon(undefined, "d1");
    const db = createD1Database(d1());
    const { manifest } = await addon.compile();
    const emulator = emulateAddon({ manifest, handler: (request) => app.fetch(request, env) });
    onTestFinished(() => emulator.close());
    const app = worker(addon, { db, publicKey: emulator.publicKeyPem, fetch: emulator.fetch });
    expect((await emulator.sendLifecycle("INSTALLED")).status).toBe(204);
    const tasks: Promise<unknown>[] = [];
    await app.scheduled({}, env, { waitUntil: (task) => tasks.push(task) });
    expect(await Promise.all(tasks)).toMatchObject([{ status: "succeeded", result: "done" }]);
    expect(reads).toEqual([emulator.workspaceId]);
    const onError = vi.fn();
    await worker(addon, { db, onError }).scheduled(
      {},
      { CLOCKIFY_PARENT_ORIGIN: "https://developer.clockify.me" },
    );
    expect(onError).toHaveBeenCalledOnce();
  });
});
