import { spawn } from "node:child_process";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { emulateAddon, type EmulateAddonOptions } from "@apet97/clockify115-testkit/addon";
import { noWorker } from "./node-needs";
import { generateFromSpec } from "../../create-clockify-addon/src/spec.mjs";
import {
  defineAddon,
  isAdmin,
  job,
  json,
  projectManagers,
  teamManagers,
  type Managers,
} from "../src/define";
import type { OutsideService } from "../src/define/outside";
import { sql } from "../src/stores/sql";
import { createSqliteDatabase } from "../src/stores/sqlite";
import {
  checkInvariants,
  openTwin,
  type CheckInvariantsOptions,
  type InvariantSetting,
  type OpenTwinOptions,
} from "../src/testing";
import { refusalLog } from "../src/testing/refusals";
import {
  EMULATOR_OPTIONS,
  ENV_OPTIONS,
  SETTING_PARTS,
  SUITE_OPTIONS,
} from "../src/testing/known-options";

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
    pause: action({
      handler: async () => {
        await new Promise((resolve) => setTimeout(resolve, 60_000));
        return json({ ok: true });
      },
    }),
    tags: action({
      uses: ["tags.list"],
      handler: async (ctx) => json({ tags: (await ctx.clockify.tags.list()).length }),
    }),
    patient: action({
      uses: ["tags.list"],
      async handler(ctx) {
        for (;;)
          try {
            return json({ tags: (await ctx.clockify.tags.list()).length });
          } catch {
            // As long as Clockify asked for. The kit itself starts no wait that ends after the time of a request.
            await new Promise((resolve) => setTimeout(resolve, 30_000));
          }
      },
    }),
    tag: action({
      uses: ["tags.create"],
      handler: async (ctx) => json(await ctx.clockify.tags.create({ name: `Tag ${ctx.now()}` })),
    }),
    begin: action({
      handler: async (ctx) => {
        const { hours } = ctx.body as { hours: number | "never" };
        const { status } = await ctx.jobs.start("long", { subjectId: String(hours) });
        return json({ status });
      },
    }),
    who: action({
      uses: ["users.list", "users.findUserTeamManagers"],
      accessLevel: "EVERYONE",
      handler: async (ctx) => {
        const { person, project } = ctx.body as { person: string; project: string };
        const [managersOf, managersIn] = await Promise.all([
          teamManagers(ctx.clockify),
          projectManagers(ctx.clockify),
        ]);
        const names = ({ people }: Managers) => people.map(({ name }) => name).sort();
        return json({
          viewer: [ctx.userId, isAdmin(ctx)],
          person: names(await managersOf(person)),
          project: names(managersIn(project)),
        });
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

describe("openTwin", { timeout: 300_000 }, () => {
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

  it("names the subject IDs that jobs have when a test waits for another one", async () => {
    const twin = await twinOf();
    await expect(twin.finished("1")).rejects.toThrow(
      'No job has the subject ID "1". No job has started.',
    );
    const begin = (hours: number) =>
      twin.call("/actions/begin", { method: "POST", body: { hours } });
    await begin(1);
    await twin.finished("1");
    await begin(2);
    await expect(twin.finished("one")).rejects.toThrow(
      'No job has the subject ID "one". The jobs have "1", "2".',
    );
  });

  it("adds a person with a team, a project or a role, and one who left", async () => {
    const twin = await twinOf();
    const project = (await twin.user("GET", "/projects")).body[0].id as string;
    const ana = twin.addPerson({ name: "Ana" });
    const former = twin.addPerson({ name: "Former lead", manages: [ana, project], left: true });
    const who = async (user: string, person = ana) => {
      const { status, body } = await twin.call("/actions/who", {
        method: "POST",
        body: { person, project },
        user,
      });
      expect(status, JSON.stringify(body)).toBe(200);
      return body as unknown;
    };
    const [owner] = twin.clock.state.users;
    // Nobody who still works here manages Ana or the project, so the owner and the admins stand in.
    expect(await who(ana)).toEqual({
      viewer: [ana, false],
      person: [owner!.name],
      project: [owner!.name],
    });
    const lead = twin.addPerson({ name: "Lea", manages: [ana, former] });
    twin.addPerson({ name: "Paul", manages: [project] });
    const admin = twin.addPerson({ name: "Ada", role: "admin" });
    expect(await who(lead)).toEqual({ viewer: [lead, false], person: ["Lea"], project: ["Paul"] });
    expect(await who(admin, lead)).toMatchObject({
      viewer: [admin, true],
      person: ["Ada", owner!.name].sort(),
    });
    expect(() => twin.addPerson({ manages: ["nobody"] })).toThrow(
      'no person and no project of this workspace has the ID "nobody"',
    );
  });

  it("gives nobody the ID of a person who was removed", async () => {
    const twin = await twinOf();
    twin.addPerson({ name: "Ana" });
    const ben = twin.addPerson({ name: "Ben" });
    const { users } = twin.clock.state;
    users.splice(
      users.findIndex(({ id }) => id === ben),
      1,
    );
    expect(twin.addPerson({ name: "Cleo" })).not.toBe(ben);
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

  it("names the request that got no answer in time, and what it waited for", async () => {
    const late = async (path: string, options: Parameters<typeof twinOf>[0] = {}) => {
      const twin = await twinOf(options);
      twin.clock.inject({
        kind: "clockify-429",
        operation: "tags.list",
        retryAfter: 30,
        remaining: 2,
      });
      const error = await twin.call(path, { method: "POST" }).then(
        () => undefined,
        (thrown: unknown) => thrown,
      );
      // Node's test runner prints an empty message for the DOMException that the emulator throws.
      expect(error).not.toBeInstanceOf(DOMException);
      expect(error).toHaveProperty("name", "TimeoutError");
      return (error as Error).message;
    };
    expect(await late("/actions/patient")).toBe(
      "POST /actions/patient did not answer in 30 s. Clockify answered tags.list with HTTP 429 and Retry-After 30.",
    );
    expect(await late("/actions/tags", { transport: () => new Promise(() => undefined) })).toBe(
      "POST /actions/tags did not answer in 30 s. Clockify did not answer tags.list.",
    );
    expect(await late("/actions/pause")).toBe(
      "POST /actions/pause did not answer in 30 s. It waited for no answer of Clockify, so look for a pause of its own or an outside service.",
    );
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
    expect((await twin.call("/actions/move", { method: "POST" })).status).toBe(503);
    expect(twin.errors[0]).toMatch(
      /HTTP 429\): PUT \S+\. The emulator allows 1 requests in 86400000 ms of its clock, which stands at 2026-/,
    );
  });

  it("tells the author of a test why a handler failed, and a reporter what an operator may see", async () => {
    const printed = vi.spyOn(console, "error").mockImplementation(() => {});
    onTestFinished(() => printed.mockRestore());
    const token = "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJhZGRvbiJ9.c2lnbmF0dXJl";
    const broken = defineAddon({
      key: "twin-errors",
      name: "Twin errors",
      baseUrl: "https://twin.example",
      actions: (action) => ({
        show: action({
          handler() {
            throw new Error("Give each row a unique key.", {
              cause: new Error(`Clockify refused ${token}.`),
            });
          },
        }),
      }),
    });
    const why = "Give each row a unique key. Caused by: Clockify refused [token].";
    const alone = await twinOf({ addon: broken, database: undefined });
    expect((await alone.call("/actions/show", { method: "POST" })).status).toBe(500);
    expect(alone.errors).toEqual([`router: ${why}`]);
    expect(printed.mock.calls).toEqual([[`[clockify-addon] router POST /actions/show: ${why}`]]);

    const onError = vi.fn();
    const watched = await twinOf({ addon: broken, database: undefined, env: { onError } });
    await watched.call("/actions/show", { method: "POST" });
    expect(watched.errors).toEqual([`router: ${why}`]);
    expect(onError.mock.calls.map(([{ message, cause }]) => [message, cause.message])).toEqual([
      ["[redacted]", "[redacted]"],
    ]);
    expect(printed).toHaveBeenCalledTimes(1);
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
    expect(twin.errors.at(-1)).toMatch(/HTTP 429\): PUT \S+\.$/);
  });

  it("stands in for the add-on's outside services, and its clock waits for their answers", async () => {
    const talking = defineAddon({
      ...addon.definition,
      webhooks: undefined,
      jobs: undefined,
      outside: {
        mail: {
          address: { variable: "MAIL_API_URL" },
          sends: ["a greeting"],
          variables: { MAIL_FROM: { type: "email", description: "The sender." } },
        },
      },
      actions: (action: never) => ({
        greet: (action as unknown as (route: object) => object)({
          async handler({ outside: { mail } }: { outside: { mail: OutsideService } }) {
            const body = mail.variables.MAIL_FROM;
            return json({
              status: (await mail.fetch("/messages", { method: "POST", body })).status,
            });
          },
        }),
      }),
    } as never);
    const greet = async (twin: Awaited<ReturnType<typeof twinOf>>) =>
      (await twin.call("/actions/greet", { method: "POST" })).body as unknown;
    const twin = await twinOf({ addon: talking });
    expect(await greet(twin)).toEqual({ status: 200 });
    expect(twin.outside.calls).toMatchObject([
      { method: "POST", path: "/messages", body: "addon@example.com" },
    ]);
    // The add-on gives up on a service after some seconds of its clock, which must not run while a service answers.
    twin.outside.answer = async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
      return new Response(null, { status: 503 });
    };
    expect(await greet(twin)).toEqual({ status: 503 });
    const own = await twinOf({
      addon: talking,
      env: { variables: { MAIL_FROM: "reports@example.com" } },
    });
    await greet(own);
    expect(own.outside.calls[0]?.body).toBe("reports@example.com");
  });

  it("says which operation the emulator cannot answer, and why", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    onTestFinished(() => warn.mockRestore());
    const printed: string[] = [];
    const twin = await twinOf({
      emulator: { now: NOW, decisions: "recorded" },
      env: { onError: (error) => printed.push((error as Error).message) },
    });
    expect((await twin.call("/actions/move", { method: "POST" })).status).toBe(500);
    expect(twin.errors).toHaveLength(1);
    expect(twin.errors[0]).toMatch(
      /HTTP 501\): PUT \S+\. The emulator cannot answer timeEntries\.update.*: \S/,
    );
    expect(printed[0]).toBe(twin.errors[0]!.replace(/^router: /, ""));
    // The line that --ready and --workflow verify look for.
    expect(warn.mock.calls).toEqual([
      [expect.stringMatching(/^warning E_TWIN_REFUSAL timeEntries\.update \(PUT /)],
    ]);
  });

  it("reports a refusal also when the test answers in its place", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    onTestFinished(() => warn.mockRestore());
    const twin = await twinOf({
      emulator: { now: NOW, decisions: "recorded" },
      transport: async (request, next) => {
        const response = await next(request);
        return response.status === 501 ? Response.json({ id: "moved" }) : response;
      },
    });
    expect((await twin.call("/actions/move", { method: "POST" })).status).toBe(200);
    expect(warn.mock.calls).toEqual([
      [expect.stringMatching(/^warning E_TWIN_REFUSAL timeEntries\.update \(PUT /)],
    ]);
  });

  it("names a write that the test answers itself, and no request that the emulator got or that failed", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    onTestFinished(() => warn.mockRestore());
    const answers = [
      () => Response.json({ code: 403, message: "Forbidden" }, { status: 403 }),
      () => Response.json({ id: "moved" }),
      () => Response.json({ id: "moved again" }),
    ];
    let direct!: typeof fetch;
    const twin = await twinOf({
      emulate: (options) => {
        const clock = emulateAddon(options);
        direct = clock.fetch;
        return clock;
      },
      transport: async (request, next) => {
        if (request.method === "PUT") return answers.shift()!();
        // `--ready` sends a request past the log of the refusals like this.
        if (request.method === "POST") return direct(request);
        return request.url.endsWith("/tags") ? Response.json([]) : next(request);
      },
    });
    await twin.runSchedules();
    const send = async (path: string) => (await twin.call(path, { method: "POST" })).status;
    const move = () => send("/actions/move");
    expect(await send("/actions/tag")).toBe(200);
    expect(await move()).not.toBe(200);
    expect(warn).not.toHaveBeenCalled();
    expect([await move(), await move()]).toEqual([200, 200]);
    expect(warn.mock.calls).toEqual([
      [
        expect.stringMatching(
          /^warning E_TWIN_STAND_IN timeEntries\.update \(PUT \S+\/workspaces\/\{id\}\/time-entries\/\{id\}\): the project's own transport answered this write with HTTP 200, and the Clockify twin never got it\. Nothing here shows what Clockify does with it\.$/,
        ),
      ],
    ]);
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
    const suite = { addon, invariants: [], steps: [{ name: "wait", run() {} }] };
    await expect(checkInvariants({ ...suite, setings: {} } as never)).rejects.toThrow(
      /checkInvariants has no option "setings"\. Use .*setting/,
    );
    await expect(
      checkInvariants({ ...suite, setting: { weekstart: "SUNDAY" } as never }),
    ).rejects.toThrow(/setting has no option "weekstart"\. Use .*weekStart/);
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

  it("knows every option of checkInvariants, and every part of its setting", () => {
    type Option = (typeof SUITE_OPTIONS)[number];
    type Part = (typeof SETTING_PARTS)[number];
    const missing: (
      Exclude<keyof CheckInvariantsOptions, Option> | Exclude<keyof InvariantSetting, Part>
    )[] = [];
    const unknown: (
      Exclude<Option, keyof CheckInvariantsOptions> | Exclude<Part, keyof InvariantSetting>
    )[] = [];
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

describe("the generated tests/twin.ts", { timeout: 300_000 }, () => {
  const stores = [
    ["node", "sqlite"],
    ["node", "memory"],
    ["node", "postgres"],
    ["worker", "d1"],
    ["worker", "memory"],
  ] as const;
  it.concurrent.for(
    stores.filter(([, store]) => store !== "postgres" || process.env.CLOCKIFY_TEST_POSTGRES_URL),
  )(
    "has the clock, the hook and the jobs on %s with %s, and passes the project's checks",
    async ([runtime, store], { skip }) => {
      if (store === "d1" && noWorker) return skip(noWorker);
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

describe("the log of the emulator's answers", () => {
  it("names each operation of the add-on that no recording answers, once and without a line", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    onTestFinished(() => warn.mockRestore());
    const id = "0000000000000000000000c1";
    const marks: Record<string, Record<string, string>> = {
      memberships: { "X-Clockify-Emulator-Decision": "model" },
      groups: { "X-Clockify-Emulator-Evidence": "inferred" },
    };
    const log = refusalLog();
    let quiet = false;
    const send = log.watch(
      async (input) => {
        const last = new URL(new Request(input).url).pathname.split("/").at(-1)!;
        return Response.json([], {
          headers: { "X-Clockify-Emulator": "synthetic", ...marks[last] },
        });
      },
      () => quiet,
    );
    const ask = (path: string, method = "GET", header = "X-Addon-Token") =>
      send(`https://api.clockify.me/api/v1/workspaces/${id}/${path}`, {
        method,
        headers: { [header]: "token" },
      });
    await ask("tags");
    await ask("user-groups/groups", "PUT", "X-Api-Key");
    quiet = true;
    await ask(`user-groups/groups`, "PUT");
    quiet = false;
    expect(log.inferred).toEqual([]);
    await ask(`projects/${id}/memberships`, "POST");
    await ask(`projects/${id}/memberships`, "POST");
    await ask("unknown/groups");
    expect(log.inferred).toEqual([
      "projects.setMembers",
      "GET /api/v1/workspaces/{id}/unknown/groups",
    ]);
    expect(log.refusals).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
  });
});
