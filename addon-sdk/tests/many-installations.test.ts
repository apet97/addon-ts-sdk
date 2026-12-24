import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import { describe, expect, it, onTestFinished } from "vitest";
import { defineAddon, job, type AddonJobContext } from "../src/define";
import { SCHEDULE_TICK_MS } from "../src/define/schedules";
import { sql, type SqlDatabase } from "../src/stores/sql";
import { worker } from "../src/runtime/worker";
import { initializeClockifyStores } from "../src/stores/schema";
import { createSqliteDatabase } from "../src/stores/sqlite";
import { openTwin } from "../src/testing";
import { countedD1 } from "./counted-d1";

/*
 * What the schedule costs an add-on that many workspaces installed, and whether each of them gets its jobs. One cron run
 * of a Worker serves all of them, and Cloudflare ends it after 1,000 D1 queries, on the free plan.
 */
const HOUR = 3_600_000;
const D1_QUERIES = 1_000;

/** Time passes on the emulator's clock. */
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * An add-on in `count` workspaces, whose hourly job does `work`. The emulator knows the first one only, so a job that
 * `uses` Clockify needs `count` 1.
 */
async function fleet(
  count: number,
  work: (ctx: AddonJobContext<"workspaces.get">) => unknown,
  database: { readonly db: SqlDatabase; readonly store: "d1" | "sqlite" },
  uses: readonly "workspaces.get"[] = [],
) {
  const runs: { readonly workspaceId: string; readonly at: number }[] = [];
  const ended: string[] = [];
  const logged: string[] = [];
  const addon = defineAddon({
    key: "fleet",
    name: "Fleet",
    baseUrl: "https://fleet.example",
    store: database.store,
    jobs: {
      sync: job({
        every: "hour",
        concurrency: "one-per-job",
        uses,
        async run(ctx) {
          runs.push({ workspaceId: ctx.workspaceId, at: ctx.now() });
          await work(ctx);
          ended.push(ctx.workspaceId);
        },
      }),
    },
  });
  const twin = await openTwin({
    addon,
    emulate: emulateAddon,
    emulator: { now: "2026-11-09T08:00:00.000Z", timeZone: "UTC" },
    database: async () => ({ db: database.db }),
    env: { onError: (error) => logged.push((error as Error).message) },
  });
  onTestFinished(() => twin.close());
  const { installations } = twin.app.stores;
  const first = (await installations.load(twin.clock.workspaceId, twin.clock.addonId))!;
  const workspaces = [twin.clock.workspaceId];
  for (let index = 1; index < count; index++) {
    const workspaceId = "f" + String(index).padStart(23, "0");
    workspaces.push(workspaceId);
    await installations.save({ ...first, workspaceId });
  }
  let planned = twin.now();
  return {
    runs,
    /** The workspaces whose job did all its work, in the order of its end. */
    ended,
    /** What the add-on's log says. */
    logged,
    workspaces,
    /** How often each workspace got its job, in the order of their IDs. */
    times: () => workspaces.map((id) => ended.filter((other) => other === id).length),
    /** The next check of the schedule, as the cron trigger makes it every five minutes. */
    check() {
      planned += SCHEDULE_TICK_MS;
      return twin.runSchedules({ at: Math.max(planned, twin.now()) });
    },
  };
}

function sqlite() {
  const db = createSqliteDatabase(":memory:");
  onTestFinished(() => db.close());
  return { db, store: "sqlite" as const };
}

describe("an add-on in many workspaces", { timeout: 120_000 }, () => {
  it("gives each of 60 workspaces its hourly job, when the job takes a minute", async () => {
    const { check, times, workspaces } = await fleet(60, () => wait(60_000), sqlite());
    for (let count = 0; count < (6 * HOUR) / SCHEDULE_TICK_MS; count++) await check();
    expect(times()).toEqual(workspaces.map(() => 6));
  });

  it("serves 400 workspaces from cron runs that each stay below the limit of D1", async () => {
    const d1 = countedD1();
    const { check, times, logged, workspaces } = await fleet(400, () => "done", {
      db: d1.db,
      store: "d1",
    });
    const queries: number[] = [];
    for (let run = 0; run < 5; run++) {
      const before = d1.queries();
      d1.invocation(D1_QUERIES);
      await check();
      queries.push(d1.queries() - before);
    }
    // Each workspace got its job once, whatever its ID is, and the last check found nothing due.
    expect(times()).toEqual(workspaces.map(() => 1));
    expect(queries.at(-1)).toBeLessThan(12);
    expect(logged).toEqual([
      expect.stringMatching(
        /^29\d due jobs wait for the next check of the schedules: .+ D1 queries/,
      ),
      expect.stringMatching(/^1[89]\d due jobs wait /),
      expect.stringMatching(/^8\d due jobs wait /),
    ]);
  });

  // docs/guides/production-kit.md calculates from these numbers how many workspaces one cron run serves.
  it.each([
    [0, 11],
    [10, 22],
    [50, 62],
  ])("spends on a job with %i requests to Clockify %i queries", async (requests, queries) => {
    const d1 = countedD1();
    const { check, times } = await fleet(
      1,
      async (ctx) => {
        for (let sent = 0; sent < requests; sent++) await ctx.clockify.workspaces.get();
      },
      { db: d1.db, store: "d1" },
      requests ? ["workspaces.get"] : [],
    );
    const cost = async () => {
      const before = d1.queries();
      await check();
      return d1.queries() - before;
    };
    // The first run costs less than a later one, which finds the job and its last run in the database.
    const first = await cost();
    expect(times()).toEqual([1]);
    const idle = await cost();
    let later = idle;
    while (times()[0] === 1) later = await cost();
    expect({ first: first - idle, later: later - idle }).toEqual({
      first: queries - 3,
      later: queries,
    });
  });

  it("puts a job that needs more queries than a run of the Worker has behind the others", async () => {
    const d1 = countedD1();
    const { check, times, logged, workspaces } = await fleet(
      4,
      async (ctx) => {
        for (let count = 0; ctx.workspaceId === workspaces[0] && count < D1_QUERIES; count++)
          await ctx.fence();
      },
      { db: d1.db, store: "d1" },
    );
    for (let count = 0; count < (3 * HOUR) / SCHEDULE_TICK_MS; count++) {
      d1.invocation(D1_QUERIES);
      await check();
    }
    expect(times()).toEqual([0, 3, 3, 3]);
    // Once in each period, and it names the job.
    expect(logged.filter((message) => message.startsWith("Job sync stopped"))).toEqual(
      Array.from({ length: 3 }, () =>
        expect.stringMatching(/^Job sync stopped before the limit of D1, 1000 queries in one /),
      ),
    );
  });

  it.each([
    ["ctx.storage", (ctx: AddonJobContext, row: number) => ctx.storage.put("rows", `${row}`, row)],
    ["ctx.secrets", (ctx: AddonJobContext) => ctx.secrets.get("token")],
    ["ctx.db", (ctx: AddonJobContext) => ctx.db.run(sql("SELECT 1"))],
    ["ctx.jobs", (ctx: AddonJobContext) => ctx.jobs.status("none")],
    ["ctx.store", (ctx: AddonJobContext, row: number) => ctx.store.getRow("none", `${row}`)],
  ] as const)(
    "stops a job that uses up the queries with %s, and serves the others",
    async (_, ask) => {
      const d1 = countedD1();
      const last: string[] = [];
      const { check, times, logged, workspaces } = await fleet(
        3,
        async (ctx) => {
          if (ctx.workspaceId !== workspaces[0]) return;
          // One failed row must not stop the others, so the job goes on after an error, until it has no row left.
          for (let row = 0; row < 2 * D1_QUERIES; row++) await ask(ctx, row).catch(() => undefined);
          await ctx.storage
            .put("rows", "last", 1)
            .catch((error: Error) => last.push(error.message));
        },
        { db: d1.db, store: "d1" },
      );
      for (let count = 0; count < (3 * HOUR) / SCHEDULE_TICK_MS; count++) {
        d1.invocation(D1_QUERIES);
        await check();
      }
      expect(times().slice(1)).toEqual([3, 3]);
      expect(last).toEqual(Array(3).fill("query-limit"));
      expect(logged.filter((message) => message.startsWith("Job sync stopped"))).toHaveLength(3);
      expect(logged.filter((message) => message.startsWith("D1_ERROR"))).toEqual([]);
      // The operator can have the paid plan, which allows 10,000. So the receipt says whose limit this is.
      d1.invocation(D1_QUERIES);
      const receipts = await d1.db.run({
        sql: "SELECT DISTINCT error FROM clockify_job_receipts WHERE error LIKE '%limit of D1%'",
        params: [],
      });
      expect(receipts).toEqual([
        {
          error:
            "The run stopped before the limit of D1: Cloudflare allows 1,000 queries in one invocation of a Worker on the free plan. The kit counts with it on each plan.",
        },
      ]);
    },
  );

  it("lets a job that was stopped store how far it came", async () => {
    const d1 = countedD1();
    let next = 0;
    const { check, ended } = await fleet(
      1,
      async (ctx) => {
        next = (await ctx.storage.get<number>("import", "next"))?.value ?? 0;
        try {
          for (; next < 1_500; next++) await ctx.fence();
        } finally {
          await ctx.storage.put("import", "next", next);
        }
      },
      { db: d1.db, store: "d1" },
    );
    for (let count = 0; count < (2 * HOUR) / SCHEDULE_TICK_MS && !ended.length; count++) {
      d1.invocation(D1_QUERIES);
      await check();
    }
    expect(ended).toHaveLength(1);
  });

  it("lets a job that the queries of other jobs stopped go first at the next check", async () => {
    const d1 = countedD1();
    const { check, ended, runs, logged, workspaces } = await fleet(
      3,
      async (ctx) => {
        for (let count = 0; count < 500; count++) await ctx.fence();
      },
      { db: d1.db, store: "d1" },
    );
    for (const done of [1, 2, 3]) {
      d1.invocation(D1_QUERIES);
      await check();
      expect(ended).toEqual(workspaces.slice(0, done));
    }
    // The second and the third one began twice. That was not their fault, so the log blames no job.
    expect(runs.map(({ workspaceId }) => workspaces.indexOf(workspaceId))).toEqual([0, 1, 1, 2, 2]);
    expect(logged.filter((message) => !message.includes("for the next check"))).toEqual([]);
  });
});

describe("the start of a Worker with D1", { timeout: 60_000 }, () => {
  const baseUrl = "https://fleet.example";
  const parentOrigin = "https://app.clockify.me";
  const installation = {
    workspaceId: "f".repeat(24),
    addonId: "fleet",
    installedAt: 1,
    addonUserId: "user",
    asUser: "owner",
    apiUrl: "https://api.example.invalid",
    backendUrl: "https://backend.example.invalid",
    authToken: "installation-fixture",
    webhooks: [],
  };

  it("costs the same number of queries however many jobs have finished", async () => {
    const d1 = countedD1();
    const once = job({ run: () => "done" });
    const start = async () => {
      const before = d1.queries();
      const app = await defineAddon({
        key: "fleet",
        name: "Fleet",
        baseUrl,
        store: "d1",
        jobs: { once },
      }).instantiate({ parentOrigin, db: d1.db });
      return { app, queries: d1.queries() - before };
    };
    const { app } = await start();
    await app.stores.installations.save(installation);
    const { queries } = await start();
    const { jobs } = app;
    const bound = { storage: {}, secrets: {}, links: {} } as never;
    const own = jobs.forInstallation(installation, async () => bound);
    const started = await own.start("once");
    if (started.status !== "started") throw new Error(started.reason);
    expect(await started.completion).toMatchObject({ status: "succeeded" });
    await d1.db.run(
      sql(
        `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2000)
         INSERT INTO clockify_job_subjects (id, generation, workspace_id, addon_id, kind, state, revision, data_json,
           created_at, updated_at, creation)
         SELECT id || i, generation, workspace_id, addon_id, kind, state, revision, data_json,
           created_at, updated_at, creation FROM clockify_job_subjects, n`,
      ),
    );
    expect((await start()).queries).toBe(queries);
  });

  it("counts for the jobs of the invocation that starts it", async () => {
    const d1 = countedD1();
    const stores = await initializeClockifyStores(d1.db);
    await stores.installations.save(installation);
    const logged: string[] = [];
    const runtime = worker(
      defineAddon({
        key: "fleet",
        name: "Fleet",
        baseUrl,
        store: "d1",
        // A start that is not cheap, as after an update for many workspaces.
        installMigrations: [
          {
            version: 1,
            async run({ storage }) {
              for (let row = 0; row < 400; row++) await storage.get("rows", `${row}`);
            },
          },
        ],
        jobs: {
          sync: job({
            every: "hour",
            concurrency: "one-per-job",
            async run(ctx) {
              for (let count = 0; count < D1_QUERIES; count++) await ctx.fence();
            },
          }),
        },
      }),
      { db: d1.db, onError: (error) => logged.push((error as Error).message) },
    );
    const work: Promise<unknown>[] = [];
    d1.invocation(D1_QUERIES);
    await runtime.scheduled(
      {},
      { CLOCKIFY_PARENT_ORIGIN: parentOrigin },
      { waitUntil: (task) => work.push(task) },
    );
    while (work.length) await work.pop();
    expect(logged).toEqual([expect.stringMatching(/^Job sync stopped before the limit of D1/)]);
  });
});

describe(
  "a set-up that needs more queries than a run of the Worker has",
  { timeout: 120_000 },
  () => {
    /** A workspace that has just installed an add-on whose set-up does `work`. */
    async function installed(work: (ctx: AddonJobContext) => unknown) {
      const d1 = countedD1();
      const logged: string[] = [];
      const starts: number[] = [];
      const addon = defineAddon({
        key: "set-up",
        name: "Set-up",
        baseUrl: "https://set-up.example",
        store: "d1",
        onInstalled: { start: "setup" },
        jobs: {
          setup: job({
            run(ctx) {
              starts.push(ctx.now());
              return work(ctx);
            },
          }),
        },
      });
      const twin = await openTwin({
        addon,
        emulate: emulateAddon,
        emulator: { now: "2026-11-09T08:00:00.000Z", timeZone: "UTC" },
        database: async () => ({ db: d1.db }),
        env: { onError: (error) => logged.push((error as Error).message) },
      });
      onTestFinished(() => twin.close());
      /** One cron run. */
      async function check() {
        d1.invocation(D1_QUERIES);
        const runs = await twin.runSchedules({ at: twin.now() });
        await twin.advance(SCHEDULE_TICK_MS);
        return runs.map(({ status }) => status);
      }
      return { twin, check, logged, starts };
    }

    it("goes on at the next checks of the schedules until it is complete, however many rows it has", async () => {
      // One query for each row that has ended would already be too many for one run.
      const rows = D1_QUERIES;
      const sent: string[] = [];
      const { twin, check, logged } = await installed(async (ctx) => {
        for (let row = 0; row < rows; row++)
          await ctx.processRow({
            rowKey: `row-${row}`,
            marker: `row-${row}`,
            send(marker) {
              sent.push(marker);
              return { status: "created", value: { id: marker } };
            },
          });
        return "complete";
      });
      expect(await twin.finished("setup")).toBe("interrupted");
      expect(sent.length).toBeGreaterThan(100);
      const runs: string[] = [];
      while (runs.length < 10 && !runs.includes("succeeded")) runs.push(...(await check()));
      expect(runs.at(-1)).toBe("succeeded");
      // Each row once.
      expect(new Set(sent).size).toBe(rows);
      expect(sent).toHaveLength(rows);
      expect(await check()).toEqual([]);
      expect(logged).toEqual([]);
    });

    it("tells the log when it stores nothing, and waits longer before each start", async () => {
      const { twin, check, logged, starts } = await installed(async (ctx) => {
        for (let count = 0; count < D1_QUERIES; count++) await ctx.fence();
      });
      expect(await twin.finished("setup")).toBe("interrupted");
      for (let count = 0; count < 8; count++) await check();
      const minutes = starts.map((at) => Math.round((at - starts[0]!) / 60_000));
      expect(minutes).toEqual([0, 5, 15, 35]);
      expect(logged).toHaveLength(starts.length);
      expect(new Set(logged)).toEqual(
        new Set([expect.stringMatching(/^Job setup stopped before the limit of D1/)]),
      );
    });
  },
);
