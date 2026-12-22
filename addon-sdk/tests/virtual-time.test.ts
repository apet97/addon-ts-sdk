import { setTimeout as delay } from "node:timers/promises";
import { createServer } from "node:http";
import { describe, expect, it, vi } from "vitest";
import { defineAddon, job, json, writeOnce } from "../src/define";
import { createSqliteDatabase } from "../src/stores/sqlite";
import { sql } from "../src/stores/sql";
import { checkInvariants, formatInvariantReport, type InvariantWorld } from "../src/testing";
import { databaseOn, virtualTime, type DrivenClock } from "../src/testing/virtual-time";

const START = Date.parse("2026-12-14T09:00:00Z");

/** The part of the emulator's clock that the harness drives, with deliveries that a test schedules. */
function clockAt(start = START) {
  let now = start;
  const queue: { due: number; run: () => Promise<void> }[] = [];
  const clock: DrivenClock & { schedule(after: number, run: () => Promise<void>): void } = {
    now: () => now,
    async advance(ms) {
      const to = now + ms;
      while (queue.length && queue[0]!.due <= to) {
        const { due, run } = queue.shift()!;
        now = due;
        await run();
      }
      now = to;
    },
    get events() {
      return queue.map(({ due }) => ({ status: "PENDING", dueAt: due }));
    },
    schedule(after, run) {
      queue.push({ due: now + after, run });
      queue.sort((a, b) => a.due - b.due);
    },
  };
  return clock;
}

describe("virtual time", { timeout: 20_000 }, () => {
  /** Work with every kind of wait that the kit and an add-on use. It notes what happens, in order. */
  async function world(now: () => number): Promise<{ order: string[]; took: number }> {
    const order: string[] = [];
    const began = now();
    const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
    const database = createSqliteDatabase(":memory:");
    const ticks = setInterval(() => order.push("tick"), 450);
    const cancelled = setTimeout(() => order.push("cancelled"), 380);
    await Promise.all([
      (async () => {
        order.push("a waits 600");
        await pause(600);
        order.push("a ended");
        await pause(520);
        order.push("a ended again");
      })(),
      (async () => {
        order.push("b waits 300");
        await pause(300);
        clearTimeout(cancelled);
        // Real work after a wait: the hash and the query end long before a's wait does.
        await crypto.subtle.digest("SHA-256", new Uint8Array(1_000_000));
        await database.run(sql("SELECT 1"));
        order.push("b worked");
        await delay(80);
        order.push("b ended");
      })(),
      (async () => {
        const signal = AbortSignal.timeout(750);
        await new Promise((resolve) => signal.addEventListener("abort", resolve));
        order.push(`c: ${(signal.reason as Error).name}`);
      })(),
      delay(3_000, undefined, { signal: AbortSignal.timeout(1_010) }).catch((error: Error) =>
        order.push(`d: ${error.name}`),
      ),
    ]);
    clearInterval(ticks);
    await database.close();
    return { order, took: now() - began };
  }

  it("keeps the order of a real clock, and does not wait", async () => {
    const real = await world(() => performance.now());
    const clock = clockAt();
    const time = await virtualTime(clock);
    const began = performance.now();
    const virtual = await time.run(() => world(() => time.now()));
    const spent = performance.now() - began;
    time.close();

    expect(virtual.order).toEqual(real.order);
    expect(real.order).toEqual([
      "a waits 600",
      "b waits 300",
      "b worked",
      "b ended",
      "tick",
      "a ended",
      "c: TimeoutError",
      "tick",
      "d: AbortError",
      "a ended again",
    ]);
    expect(virtual.took).toBe(1_120);
    expect(real.took).toBeGreaterThanOrEqual(1_110);
    expect(spent).toBeLessThan(real.took / 2);
    // The emulator's clock moved along.
    expect(clock.now()).toBe(START + 1_120);
  });

  it("leaves the timers of other code alone, during a run and after it", async () => {
    const before = globalThis.setTimeout;
    const time = await virtualTime(clockAt());
    const began = performance.now();
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(performance.now() - began).toBeGreaterThan(50);
    expect(time.now()).toBe(START);
    time.close();
    expect(globalThis.setTimeout).toBe(before);
    expect(Object.getOwnPropertyDescriptor(performance, "now")).toBeUndefined();
  });

  it("makes Clockify's deliveries in the order of their times, between the waits around them", async () => {
    const clock = clockAt();
    const time = await virtualTime(clock);
    const order: string[] = [];
    const at = (what: string) => order.push(`${what} at ${time.now() - START}`);
    // The add-on answers the first delivery after a pause, and leaves work behind that pauses longer.
    clock.schedule(1_000, async () => {
      at("first delivery");
      void time.sleep(1_500).then(() => at("work of the first delivery"));
      await time.sleep(500);
      at("first answer");
    });
    clock.schedule(60_000, async () => void at("second delivery"));
    const waiting = time.sleep(1_200).then(() => at("a wait"));
    await time.advance(3_600_000);
    at("advance ended");
    await waiting;
    time.close();
    expect(order).toEqual([
      "first delivery at 1000",
      "a wait at 1200",
      "first answer at 1500",
      "work of the first delivery at 2500",
      "second delivery at 60000",
      "advance ended at 3600000",
    ]);
    expect(clock.now()).toBe(START + 3_600_000);
  });

  it("reaches a deadline when nothing answers, but not while a local server works", async () => {
    const server = createServer((_, response) => void setTimeout(() => response.end("late"), 80));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as { port: number };
    const time = await virtualTime(clockAt());
    const answer = await time.run(async () => {
      const response = await fetch(`http://127.0.0.1:${port}`, {
        signal: AbortSignal.timeout(5_000),
      });
      return response.text();
    });
    expect(answer).toBe("late");
    expect(time.now()).toBe(START);

    const silent = time.run(
      () => new Promise((_, reject) => setTimeout(() => reject(new Error("deadline")), 60_000)),
    );
    await expect(silent).rejects.toThrow("deadline");
    expect(time.now()).toBe(START + 60_000);
    time.close();
    server.close();
  });

  it("does not let an unreferenced timer alone move the clock", async () => {
    const time = await virtualTime(clockAt());
    let renewed = 0;
    time.run(() => void setInterval(() => renewed++, 30_000).unref());
    await delay(50);
    expect([renewed, time.now()]).toEqual([0, START]);
    await time.advance(95_000);
    expect(renewed).toBe(3);
    time.close();
  });

  it("counts a database call as work", async () => {
    const time = await virtualTime(clockAt());
    const slow = databaseOn(time, {
      dialect: "sqlite",
      run: async () => (await delay(60), [{ value: 1 }]),
      atomic: async () => [],
    });
    const order: string[] = [];
    await time.run(() =>
      Promise.all([
        slow.run(sql("SELECT 1")).then(() => order.push("query")),
        new Promise<void>((resolve) => setTimeout(resolve, 1_000)).then(() => order.push("wait")),
      ]),
    );
    time.close();
    expect(order).toEqual(["query", "wait"]);
  });
});

const TAG = "0000000000000000000000d1";

/** A job with every pause of the kit: a refused read, a refused write, a failed read and its own sleep. */
const pausing = defineAddon({
  key: "pausing",
  name: "Pausing",
  baseUrl: "https://pausing.example",
  store: "sqlite",
  actions: (action) => ({
    tags: action({
      uses: ["tags.list"],
      handler: async (ctx) => json({ count: (await ctx.clockify.tags.list()).length }),
    }),
  }),
  jobs: {
    pause: job({
      every: "hour",
      concurrency: "one-per-job",
      uses: ["tags.list", "tags.update"],
      async run(ctx) {
        const began = ctx.now();
        await ctx.sleep(90_000);
        const slept = ctx.now() - began;
        await ctx.clockify.tags.list();
        const written = await writeOnce(() =>
          ctx.clockify.tags.update({ tagId: TAG, body: { name: "Paused" } }),
        );
        await ctx.storage.put("run", "last", {
          slept,
          took: ctx.now() - began,
          written: written.status,
        });
        return "done";
      },
    }),
  },
});

const last = async (world: InvariantWorld) => {
  const [row] = await world.db.run(
    sql("SELECT value_json FROM clockify_addon_data WHERE collection = 'run'"),
  );
  return JSON.parse(String(row!.value_json)) as { slept: number; took: number; written: string };
};

describe("checkInvariants and the add-on's pauses", { timeout: 60_000 }, () => {
  it("lets the pauses of a job, a read, a write and a page pass on the run's clock", async () => {
    const statuses: number[] = [];
    let seen: Awaited<ReturnType<typeof last>> | undefined;
    let page = 0;
    const began = performance.now();
    const report = await checkInvariants({
      addon: pausing,
      emulator: { seed: { tags: [{ id: TAG, name: "Plain", archived: false }] } },
      transport: async (request, next) => {
        const response = await next(request);
        statuses.push(response.status);
        return response;
      },
      invariants: [],
      steps: [
        {
          name: "Clockify refuses and fails, and the add-on waits",
          async run(world) {
            world.clock.inject({
              kind: "clockify-429",
              remaining: 1,
              operation: "tags.list",
              retryAfter: 20,
            });
            world.clock.inject({ kind: "server-error", remaining: 1, operation: "tags.list" });
            world.clock.inject({
              kind: "clockify-429",
              remaining: 1,
              operation: "tags.update",
              retryAfter: 10,
            });
            expect(await world.runSchedules()).toEqual([{ job: "pause", status: "succeeded" }]);
            seen = await last(world);
            world.clock.inject({
              kind: "clockify-429",
              remaining: 1,
              operation: "tags.list",
              retryAfter: 5,
            });
            const before = world.now();
            expect((await world.action("/actions/tags")).status).toBe(200);
            page = world.now() - before;
          },
        },
      ],
      runs: 1,
      length: 1,
    });
    expect(report.ok, formatInvariantReport(report)).toBe(true);
    expect(statuses).toEqual([429, 500, 200, 429, 200, 429, 200]);
    expect(seen).toMatchObject({ slept: 90_000, written: "applied" });
    // The sleep, the two pauses that Clockify asked for and the pause after the 500.
    expect(seen!.took).toBeGreaterThanOrEqual(120_000);
    expect(page).toBeGreaterThanOrEqual(5_000);
    expect(performance.now() - began).toBeLessThan(10_000);
  });

  it("ends ctx.sleep with the reason when the add-on's clock stands still", async () => {
    const report = await checkInvariants({
      addon: pausing,
      env: { now: () => START },
      invariants: [],
      steps: [
        {
          name: "the job sleeps",
          async run(world) {
            const [run] = await world.runSchedules();
            expect(run!.status).toBe("failed");
            expect(world.errors.join("\n")).toContain(
              "ctx.sleep(90000) cannot end: the add-on's clock stands still at 2026-12-14T09:00:00.000Z.",
            );
          },
        },
      ],
      runs: 1,
      length: 1,
    });
    expect(report.ok, formatInvariantReport(report)).toBe(true);
  });

  it("lets a person of a test send more requests than the emulator allows in one second", async () => {
    let sent = 0;
    const report = await checkInvariants({
      addon: pausing,
      invariants: [],
      steps: [
        {
          name: "a person prepares 120 tags",
          async run(world) {
            const person = world.userFetch();
            for (; sent < 120; sent++) {
              const response = await person(
                `${world.clock.url}/workspaces/${world.workspaceId}/tags`,
                {
                  method: "POST",
                  headers: { "x-api-key": "local", "content-type": "application/json" },
                  body: JSON.stringify({ name: `Tag ${sent}` }),
                },
              );
              expect(response.status).toBe(201);
            }
          },
        },
      ],
      runs: 1,
      length: 1,
    });
    expect(report.ok, formatInvariantReport(report)).toBe(true);
    expect(sent).toBe(120);
  });

  it("names what was going on when a run fails while it waits, and no step", async () => {
    const handler = vi.fn();
    const report = await checkInvariants({
      addon: pausing,
      invariants: [],
      steps: [
        {
          name: "a harmless step",
          run(world) {
            const { clock } = world;
            const advance = clock.advance.bind(clock);
            clock.advance = async (ms) => {
              handler(ms);
              await advance(ms);
              throw new Error("the wait failed");
            };
          },
        },
      ],
      runs: 1,
      length: 2,
    });
    expect(handler).toHaveBeenCalledOnce();
    expect(report.failures[0]).toMatchObject({
      invariant: "the run completes",
      phase: "step",
      step: undefined,
      message: "the wait failed (during the wait before step 1)",
    });
  });

  it.each([
    [{ faultrate: 1 }, /checkInvariants has no option "faultrate"\. Use .*faultRate/],
    [{ emulator: { timezone: "UTC" } }, /emulator has no option "timezone"\. Use .*timeZone/],
    [
      { invariants: [{ name: "a rule", imediate: true, check: () => undefined }] },
      /The invariant "a rule" has no option "imediate"/,
    ],
    [
      { steps: [{ name: "a step", wieght: 2, run: () => undefined }] },
      /The step "a step" has no option "wieght"/,
    ],
  ])("refuses the unknown option %o", async (options, message) => {
    await expect(
      checkInvariants({
        addon: pausing,
        invariants: [],
        steps: [{ name: "nothing", run: () => undefined }],
        runs: 1,
        length: 1,
        ...options,
      }),
    ).rejects.toThrow(message);
  });

  it("refuses an unknown option of a call in a step", async () => {
    const report = await checkInvariants({
      addon: pausing,
      invariants: [],
      steps: [
        {
          name: "a typing error",
          run: (world) => world.restart({ later: 5 } as never),
        },
      ],
      runs: 1,
      length: 1,
    });
    expect(report.failures[0]).toMatchObject({ phase: "step", step: 0 });
    expect(report.failures[0]!.message).toBe(
      'world.restart has no option "later". Use crash, laterMs. (during step 0: a typing error)',
    );
  });
});
