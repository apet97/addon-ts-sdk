import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { defineAddon, job, type AddonInstance } from "../src/define";
import { JOB_PERIOD_MS } from "../src/define/schedules";
import { DEFAULT_JOB_LEASE_MS } from "../src/jobs";
import { sql } from "../src/stores/sql";
import { createSqliteDatabase } from "../src/stores/sqlite";
import { openTwin } from "../src/testing";
import { countedD1 } from "./counted-d1";

const NOW = "2026-11-02T08:00:00.000Z";
const base = { key: "long-job", name: "Long job", baseUrl: "https://long.example" };

const databases = {
  sqlite() {
    const db = createSqliteDatabase(":memory:");
    onTestFinished(() => db.close());
    return { db, queries: () => 0 };
  },
  d1: countedD1,
};

// A loaded machine needs seconds to load the Clockify SDK for the first test.
const patient = { timeout: 30_000 };
describe.each(["sqlite", "d1"] as const)("the lease of a job on %s", patient, (store) => {
  it("lasts as long as the job runs", async () => {
    const addon = defineAddon({
      ...base,
      store,
      jobs: {
        slow: job({
          every: "hour",
          concurrency: "one-per-job",
          uses: ["tags.create"],
          async run(ctx) {
            await ctx.sleep(4 * DEFAULT_JOB_LEASE_MS);
            await ctx.clockify.tags.create({ name: "Done" });
          },
        }),
      },
    });
    const { db, queries } = databases[store]();
    const twin = await openTwin({
      addon,
      emulate: emulateAddon,
      emulator: { now: NOW },
      database: async () => ({ db }),
    });
    onTestFinished(() => twin.close());
    const before = queries();
    expect(await twin.runSchedules()).toMatchObject([{ job: "slow", status: "succeeded" }]);
    expect(twin.clock.state.tags.filter(({ name }) => name === "Done")).toHaveLength(1);
    // Cloudflare ends a run after 1,000 queries. Eight minutes of waiting leave most of them for the work.
    expect(queries() - before).toBeLessThan(150);
  });

  it("lasts as long as the job runs also when the developer made it short", async () => {
    const addon = defineAddon({
      ...base,
      store,
      jobs: {
        slow: job({
          every: "hour",
          concurrency: "one-per-job",
          async run(ctx) {
            await ctx.sleep(100_000);
          },
        }),
      },
    });
    const { db } = databases[store]();
    const twin = await openTwin({
      addon,
      emulate: emulateAddon,
      emulator: { now: NOW },
      database: async () => ({ db }),
      env: { jobOptions: { leaseMs: 20_000 } },
    });
    onTestFinished(() => twin.close());
    expect(await twin.runSchedules()).toMatchObject([{ job: "slow", status: "succeeded" }]);
  });

  it("ends the writes of a run whose process stood still while another run took the job", async () => {
    let clock = Date.parse(NOW);
    /** Lets a run go on. The test calls both at the same time. */
    const resume: (() => void)[] = [];
    const completions: Promise<unknown>[] = [];
    const refused: number[] = [];
    const addon = defineAddon({
      ...base,
      store,
      jobs: {
        book: job({
          uses: ["tags.create"],
          async run(ctx) {
            const run = resume.length + 1;
            await new Promise<void>((resolve) => resume.push(resolve));
            for (const write of [
              () => ctx.clockify.tags.create({ name: `Run ${run}` }),
              () => ctx.fencedAtomic([sql("SELECT 1")]),
              () => ctx.progress({ done: 1 }),
              () => ctx.sleep(0),
            ])
              await write().catch(() => refused.push(run));
          },
        }),
        start: job({
          every: "5 minutes",
          async run(ctx) {
            const started = await ctx.jobs.start("book", { subjectId: "week-44" });
            if (started.status === "started") completions.push(started.completion);
          },
        }),
      },
    });
    const { manifest } = await addon.compile();
    const emulator = emulateAddon({
      manifest,
      decisions: "model",
      handler: (request) => first.fetchHandler(request),
    });
    const { db } = databases[store]();
    const start = (): Promise<AddonInstance> =>
      addon.instantiate({
        parentOrigin: "https://app.clockify.me",
        publicKey: emulator.publicKeyPem,
        fetch: emulator.fetch,
        onError: () => undefined,
        now: () => clock,
        db,
      });
    const first = await start();
    const second = await start();
    onTestFinished(async () => {
      await Promise.all([first.shutdown(), second.shutdown()]);
      await emulator.close();
    });
    expect((await emulator.sendLifecycle("INSTALLED")).status).toBe(204);
    const started = async (app: AddonInstance) => {
      for (const run of await app.runSchedules())
        if (run.status === "started") await run.completion;
      await vi.waitFor(() => expect(resume).toHaveLength(completions.length), patient);
    };
    await started(first);
    // No timer of the first process fires in this time, as in a process that the system suspends.
    clock += JOB_PERIOD_MS["5 minutes"];
    await started(second);
    expect(completions).toHaveLength(2);
    for (const go of resume) go();
    expect(await completions[0]).toMatchObject({ status: "interrupted", reason: "lost-lease" });
    expect(await completions[1]).toMatchObject({ status: "succeeded" });
    expect(refused).toEqual([1, 1, 1, 1]);
    const tags = emulator.state.tags.map(({ name }) => String(name));
    expect(tags.filter((name) => name.startsWith("Run"))).toEqual(["Run 2"]);
  });
});
