import { setTimeout as delay } from "node:timers/promises";
import { AsyncResource } from "node:async_hooks";
import { execFile } from "node:child_process";
import { randomBytes, scrypt } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer, get } from "node:http";
import { promisify } from "node:util";
import { gzip } from "node:zlib";
import { describe, expect, it } from "vitest";
import { defineAddon, job, json, writeOnce } from "../src/define";
import { createSqliteDatabase } from "../src/stores/sqlite";
import { sql } from "../src/stores/sql";
import {
  checkInvariants,
  formatInvariantReport,
  outsideReceiver,
  type InvariantWorld,
  type OutsideReceiver,
} from "../src/testing";
import { bareWorld } from "./bare-world";
import { databaseOn, virtualTime, type DrivenClock } from "../src/testing/virtual-time";

/** The real timer, also while a clock has replaced the global one. */
const realTimeout = globalThis.setTimeout;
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

// First in this file: a timer that another test leaves behind is work, and then the clock takes more care.
describe("the real time of a wait", { timeout: 20_000 }, () => {
  it("is nothing for a long wait while the process does nothing else", async () => {
    const time = await virtualTime(clockAt());
    const began = performance.now();
    for (let hour = 0; hour < 200; hour++) await time.sleep(3_600_000);
    time.close();
    // A pause of 50 ms before each would take 10 seconds.
    expect(performance.now() - began).toBeLessThan(2_500);
  });

  it.each<[string, () => Promise<unknown>]>([
    ["a timer", () => delay(25)],
    ["a file", () => readFile("package.json")],
    ["a hash", () => crypto.subtle.digest("SHA-256", new Uint8Array(5_000_000))],
    ["a child process", () => promisify(execFile)("true")],
  ])("lets %s that started on no clock end first", async (_, start) => {
    const time = await virtualTime(clockAt());
    const order: string[] = [];
    await Promise.all([
      start().then(() => order.push("work")),
      time.sleep(3_600_000).then(() => order.push("wait")),
    ]);
    time.close();
    expect(order).toEqual(["work", "wait"]);
  });

  /** Call a service on the clock, with the kit's deadline for a send. */
  async function call(answer: OutsideReceiver["answer"]) {
    const time = await virtualTime(clockAt());
    await using service = await outsideReceiver(undefined);
    service.answer = answer;
    const send = () =>
      fetch(service.origin, { method: "POST", signal: AbortSignal.timeout(10_000) }).then(
        ({ status }) => status,
        (error: Error) => error.name,
      );
    const began = performance.now();
    const result = await time.run(send);
    const spent = performance.now() - began;
    const passed = time.now() - START;
    // A call that has ended changes nothing for the next one.
    service.answer = () => delay(100).then(() => 201);
    const next = await time.run(send);
    time.close();
    return { result, passed, next, spent };
  }

  it.each<[string, OutsideReceiver["answer"]]>([
    ["never answers", () => "no-answer"],
    ["waits for the test", () => new Promise<never>(() => undefined)],
  ])("is short for the deadline of a call when the service %s", async (_, answer) => {
    const { spent, ...rest } = await call(answer);
    expect(rest).toEqual({ result: "TimeoutError", passed: 10_000, next: 201 });
    expect(spent).toBeLessThan(3_000);
  });

  it.each<[string, () => Promise<unknown>]>([
    ["a timer", () => delay(300)],
    [
      "a child process",
      () => promisify(execFile)(process.execPath, ["-e", "setTimeout(() => {}, 200)"]),
    ],
    [
      "a key derivation",
      () =>
        new Promise((done) => scrypt("secret", "salt", 32, { N: 65_536, maxmem: 2 ** 27 }, done)),
    ],
    [
      "another service",
      async () => {
        await using other = await outsideReceiver(undefined);
        other.answer = () => delay(200).then(() => 200);
        await fetch(other.origin);
      },
    ],
  ])("is what the answer of a service needs that waits for %s", async (_, prepare) => {
    const { spent: _spent, ...rest } = await call(() => prepare().then(() => 200));
    expect(rest).toEqual({ result: 200, passed: 0, next: 201 });
  });
});

describe("virtual time", { timeout: 20_000 }, () => {
  /**
   * Work with every kind of wait that the kit and an add-on use. It notes what happens, in order. A busy machine
   * delays a wait that follows another one twice, so 130 ms or more lie between such a wait and the next one.
   */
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
        await delay(20);
        order.push("b ended");
      })(),
      (async () => {
        const signal = AbortSignal.timeout(750);
        await new Promise((resolve) => signal.addEventListener("abort", resolve));
        order.push(`c: ${(signal.reason as Error).name}`);
      })(),
      delay(3_000, undefined, { signal: AbortSignal.timeout(1_060) }).catch((error: Error) =>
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

  it("does not let a timer that nobody waits for move the clock", async () => {
    const time = await virtualTime(clockAt());
    let renewed = 0;
    time.run(() => {
      setInterval(() => renewed++, 30_000).unref();
      setTimeout(() => undefined, 1_000).unref();
      // The deadline of a request that got its answer.
      AbortSignal.timeout(2_000);
    });
    // Much longer than the pause before a long wait ends.
    await delay(300);
    expect([renewed, time.now()]).toEqual([0, START]);
    // Somebody waits for this one.
    const aborted = time.run(
      () => new Promise((resolve) => AbortSignal.timeout(500).addEventListener("abort", resolve)),
    );
    await aborted;
    expect(time.now()).toBe(START + 500);
    await time.advance(94_500);
    expect(renewed).toBe(3);
    time.close();
  });

  it("counts a database call as work", async () => {
    // Like a driver with an open connection: the answer comes from work that did not start on the clock.
    const connection = AsyncResource.bind((answer: () => void) => void realTimeout(answer, 100));
    const time = await virtualTime(clockAt());
    const slow = databaseOn(time, {
      dialect: "sqlite",
      run: async () => {
        await new Promise<void>((resolve) => connection(resolve));
        return [{ value: time.now() }];
      },
      atomic: async () => [],
    });
    const order: string[] = [];
    await time.run(() =>
      Promise.all([
        slow
          .run(sql("SELECT 1"))
          .then(([row]) => order.push(`query at ${Number(row!.value) - START}`)),
        new Promise<void>((resolve) => setTimeout(resolve, 1_000)).then(() => order.push("wait")),
      ]),
    );
    time.close();
    expect(order).toEqual(["query at 0", "wait"]);
  });

  const answers = createServer((_, response) => void realTimeout(() => response.end("ok"), 60));
  const large = randomBytes(2_000_000);
  /** Work outside the event loop, none of which the clock knows by name. */
  const work: Record<string, () => Promise<unknown>> = {
    "a file": () => readFile("package.json"),
    "node:crypto": () =>
      new Promise((resolve) =>
        scrypt("secret", "salt", 32, { N: 32_768, maxmem: 2 ** 26 }, resolve),
      ),
    "node:zlib": () => promisify(gzip)(large),
    "a web stream": () =>
      new Response(
        new Blob([large]).stream().pipeThrough(new CompressionStream("gzip")),
      ).arrayBuffer(),
    async WebCrypto() {
      const { subtle } = crypto;
      const key = await subtle.importKey("raw", new Uint8Array(8), "PBKDF2", false, ["deriveBits"]);
      const salt = new Uint8Array(8);
      return subtle.deriveBits(
        { name: "PBKDF2", hash: "SHA-256", salt, iterations: 200_000 },
        key,
        256,
      );
    },
    "a child process": () => promisify(execFile)(process.execPath, ["-e", "0"]),
    "node:http": () =>
      new Promise((resolve, reject) => {
        const { port } = answers.address() as { port: number };
        get({ port }, (response) => response.resume().on("end", resolve)).on("error", reject);
      }),
    async "turns of the event loop"() {
      for (let turn = 0; turn < 50; turn++) await new Promise((resolve) => setImmediate(resolve));
    },
  };
  it.each(Object.keys(work))("ends %s before a deadline, as a real clock does", async (name) => {
    await new Promise<void>((resolve) => answers.listen(0, resolve));
    const race = (deadline: number) =>
      Promise.race([
        work[name]!().then(() => "work"),
        new Promise((resolve) => setTimeout(() => resolve("deadline"), deadline)),
      ]);
    try {
      expect(await race(4_000)).toBe("work");
      for (const deadline of [2_000, 4_000, 8_000]) {
        const time = await virtualTime(clockAt());
        const first = await time.run(() => race(deadline));
        expect([first, time.now()]).toEqual(["work", START]);
        // The work is over, so the next wait passes at once.
        const began = performance.now();
        await time.sleep(60_000);
        expect(performance.now() - began).toBeLessThan(1_000);
        time.close();
      }
    } finally {
      answers.closeAllConnections();
      await new Promise((resolve) => answers.close(resolve));
    }
  });

  it("ends a short deadline before longer work", async () => {
    const time = await virtualTime(clockAt());
    const first = await time.run(() =>
      Promise.race([
        promisify(execFile)(process.execPath, ["-e", "setTimeout(() => {}, 1000)"]),
        new Promise((resolve) => setTimeout(() => resolve("deadline"), 100)),
      ]),
    );
    expect(first).toBe("deadline");
    time.close();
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

const WRITE = "jobs.pause tags.update";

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
      ...bareWorld,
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
      ...bareWorld,
      addon: pausing,
      env: { now: () => START },
      invariants: [],
      untriedWrites: { [WRITE]: "The job fails before it" },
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
      ...bareWorld,
      addon: pausing,
      invariants: [],
      untriedWrites: { [WRITE]: "The test starts no job" },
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
    const waits = new Map<object, number>();
    const report = await checkInvariants({
      ...bareWorld,
      addon: pausing,
      invariants: [],
      steps: [
        {
          name: "a harmless step",
          run(world) {
            const { clock } = world;
            const advance = clock.advance.bind(clock);
            clock.advance = async (ms) => {
              waits.set(clock, (waits.get(clock) ?? 0) + 1);
              await advance(ms);
              throw new Error("the wait failed");
            };
          },
        },
      ],
      runs: 1,
      length: 2,
    });
    // The seed runs in the drawn world and again in simpler ones. Each run ends in its first wait.
    expect(new Set(waits.values())).toEqual(new Set([1]));
    expect(report.failures[0]).toMatchObject({
      invariant: "the run completes",
      phase: "step",
      step: undefined,
      message: "the wait failed (during the wait before step 1)",
    });
  });

  it("names the wait for redeliveries when a run fails in it", async () => {
    const report = await checkInvariants({
      ...bareWorld,
      addon: pausing,
      invariants: [],
      steps: [
        {
          name: "a delivery waits",
          run({ clock }) {
            Object.defineProperty(clock, "events", {
              get() {
                throw new Error("no deliveries");
              },
            });
          },
        },
      ],
      runs: 1,
      length: 1,
    });
    expect(report.failures[0]!.message).toBe(
      "no deliveries (during the wait for Clockify's redeliveries after step 0: a delivery waits)",
    );
  });

  it.each([
    [{ faultrate: 1 }, /checkInvariants has no option "faultrate"\. Use .*faultRate/],
    [{ emulator: { timezone: "UTC" } }, /emulator has no option "timezone"\. Use .*timeZone/],
    [{ env: { nwo: 1 } as object }, /env has no option "nwo"\. Use .*now/],
    [{ upgrade: { from: 1, befor: 1 } }, /upgrade has no option "befor"\. Use from, before/],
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

  it.each([
    [
      (world: InvariantWorld) => world.restart({ later: 5 } as never),
      'world.restart has no option "later". Use crash, laterMs.',
    ],
    [
      (world: InvariantWorld) => world.action("/actions/tags", {}, { rolle: "admin" } as never),
      'world.action has no option "rolle". Use user, role.',
    ],
  ])("refuses an unknown option of a call in a step", async (call, message) => {
    const report = await checkInvariants({
      ...bareWorld,
      addon: pausing,
      invariants: [],
      steps: [
        {
          name: "a typing error",
          run: async (world) => void (await call(world)),
        },
      ],
      runs: 1,
      length: 1,
    });
    expect(report.failures[0]).toMatchObject({ phase: "step", step: 0 });
    expect(report.failures[0]!.message).toBe(`${message} (during step 0: a typing error)`);
  });

  it("keeps the request budget of a run out of the add-on's database", async () => {
    // D1 and PostgreSQL share the budget through a table by default, and its slots follow the real clock.
    let slots: unknown;
    const report = await checkInvariants({
      ...bareWorld,
      addon: defineAddon({ ...pausing.definition, store: "d1" } as never),
      database: async () => {
        const db = createSqliteDatabase(":memory:");
        return {
          db: { dialect: "d1", run: (one) => db.run(one), atomic: (all) => db.atomic(all) },
          close: () => db.close(),
        };
      },
      invariants: [],
      untriedWrites: { [WRITE]: "The test starts no job" },
      steps: [
        {
          name: "a page reads tags",
          async run(world) {
            expect((await world.action("/actions/tags")).status).toBe(200);
            slots = await world.db.run(sql("SELECT * FROM clockify_addon_request_budget"));
          },
        },
      ],
      runs: 1,
      length: 1,
    });
    expect(report.ok, formatInvariantReport(report)).toBe(true);
    expect(slots).toEqual([]);
  });
});
