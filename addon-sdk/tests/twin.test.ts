import { spawn } from "node:child_process";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { emulateAddon, type EmulateAddonOptions } from "@apet97/clockify115-testkit/addon";
import { generateFromSpec } from "../../create-clockify-addon/src/spec.mjs";
import { defineAddon, job, json } from "../src/define";
import { sql } from "../src/stores/sql";
import { createSqliteDatabase } from "../src/stores/sqlite";
import { openTwin, type OpenTwinOptions } from "../src/testing";
import { EMULATOR_OPTIONS, ENV_OPTIONS } from "../src/testing/known-options";

const NOW = "2026-11-02T08:00:00.000Z";
const HOUR = 3_600_000;

/** What each attempt of the webhook does: pause for this long, or fail. */
const attempts: (number | undefined)[] = [];

const addon = defineAddon({
  key: "twin-clock",
  name: "Twin clock",
  baseUrl: "https://twin.example",
  store: "sqlite",
  actions: (action) => ({
    now: action({ handler: (ctx) => json({ now: ctx.now() }) }),
    begin: action({
      handler: async (ctx) => {
        const { hours } = ctx.body as { hours: number | "never" };
        const { status } = await ctx.jobs.start("long", { subjectId: String(hours) });
        return json({ status });
      },
    }),
    move: action({
      uses: ["timeEntries.update"],
      handler: async (ctx) => {
        // No recording has a time with a fraction of a second.
        await ctx.clockify.timeEntries.update({
          timeEntryId: "000000000000000000001201",
          body: { start: "2026-11-01T08:00:00.5Z", end: "2026-11-01T09:00:00.5Z" },
        });
        return json({ ok: true });
      },
    }),
  }),
  webhooks: (webhook) => ({
    slow: webhook({
      events: ["NEW_CLIENT"],
      async handler() {
        const next = attempts.shift();
        if (next === undefined) throw new Error("The first attempt fails.");
        await new Promise((resolve) => setTimeout(resolve, next));
      },
    }),
  }),
  jobs: {
    /** Ends after the hours of its subject's name, or never. */
    long: job({
      concurrency: "one-per-job",
      async run(ctx) {
        if (ctx.subjectId === "never") await new Promise(() => undefined);
        await ctx.sleep(Number(ctx.subjectId) * HOUR);
      },
    }),
    nightly: job({
      every: "day",
      concurrency: "one-per-job",
      uses: ["tags.list"],
      async run(ctx) {
        await ctx.sleep(30_000);
        return { ran: ctx.now(), tags: (await ctx.clockify.tags.list()).length };
      },
    }),
  },
});

const database = async () => {
  const db = createSqliteDatabase(":memory:");
  return { db, close: () => db.close() };
};

async function twinOf(options: Partial<OpenTwinOptions<ReturnType<typeof emulateAddon>>> = {}) {
  const twin = await openTwin({
    addon,
    emulate: emulateAddon,
    database,
    emulator: { now: NOW },
    ...options,
  });
  onTestFinished(() => twin.close());
  return twin;
}

describe("openTwin", { timeout: 60_000 }, () => {
  it("gives the add-on the emulator's clock and runs the due jobs at a chosen time", async () => {
    const twin = await twinOf();
    const page = async () =>
      ((await twin.call("/actions/now", { method: "POST" })).body as { now: number }).now;
    // The emulator's clock. Two requests never read the same time.
    const first = await page();
    expect(first - Date.parse(NOW)).toBeLessThan(5);
    expect(await page()).toBe(first + 1);
    await twin.advance(1_000);
    expect(await page()).toBe(first + 1_002);
    expect(twin.clock.now()).toBe(Date.parse(NOW) + 1_000);
    const began = performance.now();
    const night = "2026-11-03T02:00:00Z";
    const [run] = await twin.runSchedules({ at: night });
    // The job's own pause of 30 s passed on the same clock.
    expect(run).toMatchObject({ job: "nightly", status: "succeeded" });
    const late = (run!.result as { ran: number }).ran - Date.parse(night);
    expect(late).toBeGreaterThanOrEqual(30_000);
    expect(late).toBeLessThan(30_010);
    expect(performance.now() - began).toBeLessThan(5_000);
    expect(await twin.runSchedules()).toEqual([
      { job: "nightly", status: "skipped", reason: "not-due" },
    ]);
    expect(twin.clock.now()).toBe(Date.parse(night) + 30_000 + HOUR);
    await expect(twin.runSchedules({ at: NOW })).rejects.toThrow(/needs a time at or after 2026-/);
  });

  it("sleeps on a clock that counts whole seconds", async () => {
    let clock!: ReturnType<typeof emulateAddon>;
    const twin = await twinOf({
      emulate: (options) => (clock = emulateAddon(options)),
      env: { now: () => Math.floor(clock.now() / 1_000) * 1_000 },
    });
    const [run] = await twin.runSchedules();
    expect(run).toMatchObject({ job: "nightly", status: "succeeded" });
  });

  it("waits for a job that pauses for an hour, and gives up on a stuck one", async () => {
    const twin = await twinOf();
    const start = async (hours: number | "never") =>
      (await twin.call("/actions/begin", { method: "POST", body: { hours } })).body as unknown;
    const began = twin.clock.now();
    expect(await start(1)).toEqual({ status: "started" });
    expect(await twin.finished("1")).toBe("succeeded");
    const took = twin.clock.now() - began;
    expect(took).toBeGreaterThanOrEqual(HOUR);
    expect(took).toBeLessThan(HOUR + 2_000);
    expect(await start("never")).toEqual({ status: "started" });
    await expect(twin.finished("never")).rejects.toThrow(
      "Job subject never did not end in 2 hours of the add-on's clock.",
    );
  });

  it("puts transport between the add-on and Clockify, and lets the add-on wait out a 429", async () => {
    const sent: string[] = [];
    const twin = await twinOf({
      transport: async (request, next) => {
        const response = await next(request);
        sent.push(`${request.method} ${response.status}`);
        return response;
      },
    });
    twin.clock.inject({
      kind: "clockify-429",
      operation: "tags.list",
      retryAfter: 25,
      remaining: 2,
    });
    const [run] = await twin.runSchedules();
    expect(run!.status).toBe("succeeded");
    expect(sent).toEqual(["GET 429", "GET 429", "GET 200"]);
    expect(twin.now()).toBeGreaterThanOrEqual(Date.parse(NOW) + HOUR + 80_000);
  });

  it("aims a fault at the add-on, not at the person of the test", async () => {
    const twin = await twinOf();
    twin.clock.inject({ kind: "server-error", operation: "tags.list", remaining: 1 });
    expect((await twin.user("GET", "/tags")).status).toBe(200);
    expect(twin.clock.requests.map(({ kind }) => kind)).not.toContain("synthetic");
    await twin.runSchedules();
    expect(twin.clock.clearFaults()).toBe(0);
  });

  it("gives up on a slow webhook on the test's clock, whoever caused it", async () => {
    const twin = await twinOf({
      emulator: { now: NOW, dispatchTimeoutMs: 8_000, webhookRetryMs: [500] },
    });
    const { clock } = twin;
    const person = clock.asUser(clock.userId, { settings: clock.settings, scope: clock.scope });
    const clients = `${clock.url}/workspaces/${clock.workspaceId}/clients`;
    const create = async (name: string) => {
      const response = await person.fetch(clients, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name }),
      });
      expect(response.status).toBe(201);
    };
    // The handler pauses for longer than Clockify waits.
    attempts.push(60_000);
    await create("Slow");
    expect(clock.events.map(({ status }) => status)).toEqual(["RETRYING"]);
    expect(clock.now()).toBe(Date.parse(NOW) + 8_000);
    // An attempt holds the emulator's clock for seconds while a person waits out the request limit.
    await twin.advance(1_000);
    attempts.push(undefined, 7_500);
    await create("Slow at the second attempt");
    for (let sent = 0; sent < 60; sent++) expect((await person.fetch(clients)).status).toBe(200);
    expect(attempts).toEqual([]);
  });

  it("keeps the request budget out of the add-on's database", async () => {
    const twin = await twinOf({
      addon: defineAddon({ ...addon.definition, store: "d1" } as never),
      database: async () => {
        const { db, close } = await database();
        return {
          db: { dialect: "d1", run: (one) => db.run(one), atomic: (all) => db.atomic(all) },
          close,
        };
      },
    });
    expect((await twin.runSchedules())[0]!.status).toBe("succeeded");
    expect(await twin.db!.run(sql("SELECT * FROM clockify_addon_request_budget"))).toEqual([]);
  });

  it("seeds more records than the emulator takes in one second", async () => {
    const twin = await twinOf();
    for (let tag = 0; tag < 130; tag++)
      expect((await twin.user("POST", "/tags", { name: `Tag ${tag}` })).status).toBe(201);
    // The other ways to act as a person.
    const { clock } = twin;
    const { settings, scope } = clock;
    for (const person of [
      clock,
      clock.asUser(clock.userId, { settings, scope }),
      clock.asRole("admin"),
    ])
      for (let sent = 0; sent < 60; sent++) {
        const answer = await person.fetch(`${clock.url}/workspaces/${clock.workspaceId}/tags`);
        expect(answer.status).toBe(200);
      }
  });

  it("says that the emulator's own request limit refused the add-on", async () => {
    const twin = await twinOf({
      emulator: { now: NOW, rateLimit: { limit: 1, windowMs: 86_400_000 } },
    });
    const [run] = await twin.runSchedules();
    expect(run!.status).toBe("succeeded");
    expect((await twin.call("/actions/move", { method: "POST" })).status).toBe(500);
    expect(twin.errors[0]).toMatch(
      /HTTP 429\)\. The emulator allows 1 requests in 86400000 ms of its clock, which stands at 2026-/,
    );
  });

  it("does not give that reason for a fault that a test injected later", async () => {
    const twin = await twinOf({
      emulator: { now: NOW, rateLimit: { limit: 1, windowMs: 86_400_000 } },
    });
    await twin.runSchedules();
    await twin.call("/actions/move", { method: "POST" });
    expect(twin.errors.at(-1)).toContain("The emulator allows 1 requests");
    await twin.advance(2 * 86_400_000);
    twin.clock.inject({ kind: "clockify-429", remaining: 50 });
    await twin.call("/actions/move", { method: "POST" });
    expect(twin.errors).toHaveLength(2);
    expect(twin.errors.at(-1)).toMatch(/HTTP 429\)\.$/);
  });

  it("says which operation the emulator cannot answer, and why", async () => {
    const printed: string[] = [];
    const twin = await twinOf({
      emulator: { now: NOW, decisions: "recorded" },
      env: { onError: (error) => printed.push((error as Error).message) },
    });
    expect((await twin.call("/actions/move", { method: "POST" })).status).toBe(500);
    expect(twin.errors).toHaveLength(1);
    expect(twin.errors[0]).toMatch(
      /HTTP 501\)\. The emulator cannot answer timeEntries\.update.*: \S/,
    );
    expect(printed[0]).toBe(twin.errors[0]!.replace(/^router: /, ""));
  });

  it("refuses an option that it does not know", async () => {
    await expect(twinOf({ emulator: { nwo: NOW } })).rejects.toThrow(
      /startTwin has no option "nwo"\. Use .*now.*, transport, env\.$/,
    );
    await expect(twinOf({ env: { nwo: () => 1 } as never })).rejects.toThrow(
      /env has no option "nwo"\. Use .*now/,
    );
    const twin = await twinOf();
    await expect(twin.runSchedules({ time: NOW } as never)).rejects.toThrow(
      /twin\.runSchedules has no option "time"\. Use at\./,
    );
    await expect(twin.call("/actions/now", { methd: "POST" } as never)).rejects.toThrow(/"methd"/);
  });

  it("knows every option of emulateAddon", () => {
    // The type check fails here when the testkit adds or removes an option.
    type Known = (typeof EMULATOR_OPTIONS)[number] | "manifest" | "handler";
    const missing: Exclude<keyof EmulateAddonOptions, Known>[] = [];
    const unknown: Exclude<Known, keyof EmulateAddonOptions>[] = [];
    const none: never[] = [...missing, ...unknown];
    expect(none).toEqual([]);
  });

  it("knows every runtime option of env", () => {
    type Known = (typeof ENV_OPTIONS)[number];
    type Env = keyof NonNullable<OpenTwinOptions<ReturnType<typeof emulateAddon>>["env"]>;
    const missing: Exclude<Env, Known>[] = [];
    const unknown: Exclude<Known, Env>[] = [];
    const none: never[] = [...missing, ...unknown];
    expect(none).toEqual([]);
  });
});

const run = (command: string, args: string[], cwd: string) =>
  new Promise<{ code: number | null; output: string }>((done) => {
    const child = spawn(command, args, { cwd, env: { ...process.env, NO_COLOR: "1" } });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    child.on("close", (code) => done({ code, output }));
  });

const generated = `import assert from "node:assert/strict";
import { test } from "node:test";
import { startTwin } from "./twin.js";

test("the twin has a clock, a hook for requests and the add-on's jobs", async (t) => {
  let sent = 0;
  const twin = await startTwin(t, {
    now: "2026-11-02T08:00:00Z",
    transport: (request, next) => {
      sent++;
      return next(request);
    },
  });
  JOBS
  assert.equal(twin.clock.state.tags.length > 0, true);
  assert.equal(twin.clock.environment().decisions, "model");
  assert.equal(new Date(twin.clock.now()).toISOString(), "2026-11-03T02:00:00.000Z");
  assert.equal(sent, 0);
});
`;
const jobs = `const runs = await twin.runSchedules({ at: "2026-11-03T02:00:00Z" });
  assert.deepEqual(runs.map(({ job, status }) => [job, status]), [["nightly", "succeeded"]]);`;

describe("the generated tests/twin.ts", { timeout: 180_000 }, () => {
  const stores = [
    ["node", "sqlite"],
    ["node", "memory"],
    ["node", "postgres"],
    ["worker", "d1"],
    ["worker", "memory"],
  ] as const;
  it.concurrent.each(
    stores.filter(([, store]) => store !== "postgres" || process.env.CLOCKIFY_TEST_POSTGRES_URL),
  )(
    "has the clock, the hook and the jobs on %s with %s, and passes the project's checks",
    async (runtime, store) => {
      const directory = await mkdtemp(join(tmpdir(), "generated-twin-"));
      try {
        await generateFromSpec({
          directory,
          spec: {
            specVersion: 2,
            key: "generated-twin",
            name: "Generated twin",
            runtime,
            store,
            webhooks: { tags: { events: ["NEW_TAG"] } },
            ...(store !== "memory" && { jobs: { nightly: { every: "day" } } }),
          } as never,
        });
        await symlink(
          resolve(import.meta.dirname, "../../node_modules"),
          join(directory, "node_modules"),
          "junction",
        );
        await writeFile(
          join(directory, "tests/clock.test.ts"),
          generated.replace(
            "JOBS",
            store === "memory" ? "await twin.advance(18 * 3_600_000);" : jobs,
          ),
        );
        const tested = await run(
          process.execPath,
          ["--import", "tsx", "--test", "tests/clock.test.ts"],
          directory,
        );
        expect(tested.code, tested.output).toBe(0);
        const typed = await run("npm", ["run", "--silent", "typecheck"], directory);
        expect(typed.code, typed.output).toBe(0);
        const linted = await run("npm", ["run", "--silent", "lint"], directory);
        expect(linted.code, linted.output).toBe(0);
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    },
  );
});
