import { UnauthorizedError } from "@apet97/clockify115-sdk/errors";
import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  action,
  defineAddon,
  job,
  writeOnce,
  type AddonInstance,
  type CompiledAddon,
  type RuntimeEnv,
} from "../src/define";
import { awaitActivation, TOKEN_ACTIVATION_MS } from "../src/define/activation";
import { createSqliteDatabase, sql, type SqlDatabase } from "../src/stores/sqlite";
import {
  buildInstalledPayload,
  createTestLifecycleRequest,
  generateTestKeys,
  signTestToken,
  openTwin,
} from "../src/testing";
import { countedD1 } from "./counted-d1";
import { ownDatabase, postgresUrl } from "./own-database";

const base = {
  key: "standard-tags",
  name: "Standard tags",
  baseUrl: "https://tags.example",
  store: "sqlite",
} as const;
const parentOrigin = "https://app.clockify.me";
/** Clockify's answer to a token that does not work yet, or not any more. */
const refusal = () => Response.json({ code: 4017, message: "Token is not valid" }, { status: 401 });

/**
 * A Clockify that refuses the installation token until the add-on has answered INSTALLED, and then `lag` more calls.
 * With `state.answer` it answers every later call so.
 */
async function install(
  addon: CompiledAddon,
  { lag = 0, env = {} as RuntimeEnv, db = createSqliteDatabase(":memory:") as SqlDatabase } = {},
) {
  const { manifest } = await addon.compile();
  const state = {
    answered: false,
    refused: 0,
    gone: false,
    answer: undefined as (() => Response) | undefined,
    app: undefined as Pick<AddonInstance, "fetchHandler"> | undefined,
  };
  const emulator = emulateAddon({
    manifest,
    handler: (request) => (state.app ?? addon).fetchHandler(request),
  });
  const clockify: typeof fetch = async (input, init) => {
    if (state.gone || !state.answered || state.refused < lag) {
      state.refused++;
      return refusal();
    }
    return state.answer?.() ?? emulator.fetch(input, init);
  };
  const app = await addon.ready({
    parentOrigin,
    publicKey: emulator.publicKeyPem,
    db,
    fetch: clockify,
    ...env,
  });
  onTestFinished(async () => {
    await app.shutdown();
    await emulator.close();
    await db.close?.();
  });
  const send = async () => {
    state.answered = false;
    const { status } = await emulator.sendLifecycle("INSTALLED");
    state.answered = true;
    return status;
  };
  const ids = { workspaceId: emulator.workspaceId, addonId: emulator.addonId };
  const jobs = app.jobs.forInstallation(ids, () => Promise.reject(new Error("No client.")));
  const ended = (name = "setup") =>
    vi.waitFor(
      async () => {
        const subject = await jobs.status(name);
        expect(subject?.status).toBe("unowned");
        return subject?.state;
      },
      { timeout: 10_000 },
    );
  const receipts = async () =>
    (await db.run(sql("SELECT status FROM clockify_job_receipts"))).map((row) => row.status);
  /** The installations whose set-up has not finished. */
  const marks = async () =>
    (await db.run(sql("SELECT item_key FROM clockify_addon_data WHERE collection = 'kit/setup'")))
      .length;
  return { app, db, emulator, clockify, ids, state, send, ended, receipts, marks };
}

function latch() {
  let release!: () => void;
  const ready = new Promise<void>((resolve) => (release = resolve));
  return { ready, release };
}

/** A `waitUntil`, and the end of all that it was given. */
function background() {
  const tasks: Promise<unknown>[] = [];
  return {
    waitUntil: (task: Promise<unknown>) => void tasks.push(task),
    async finished() {
      while (tasks.length) await Promise.allSettled(tasks.splice(0));
    },
  };
}

describe("onInstalled: { start }", { timeout: 20_000 }, () => {
  it("starts the job, which waits until the token works, in one run and with a write as its first call", async () => {
    const results: string[] = [];
    const addon = defineAddon({
      ...base,
      onInstalled: { start: "setup" },
      jobs: {
        setup: job({
          uses: ["tags.create", "tags.list"],
          async run(ctx) {
            const result = await writeOnce(() => ctx.clockify.tags.create({ name: "Travel" }));
            results.push(result.status);
            const { data } = await ctx.clockify.tags.list({ name: "Travel" }).withRawResponse();
            results.push(...data.map(({ name }) => name));
          },
        }),
      },
    });
    const { send, ended, state, receipts, emulator } = await install(addon, { lag: 2 });
    expect(await send()).toBe(204);
    expect(await ended()).toBe("succeeded");
    expect(state.refused).toBe(2);
    expect(results).toEqual(["applied", "Travel"]);
    expect(emulator.state.tags.filter(({ name }) => name === "Travel")).toHaveLength(1);
    expect(await receipts()).toEqual(["succeeded"]);
  });

  it("keeps one run when Clockify sends INSTALLED again, and runs again after that run", async () => {
    const gate = latch();
    let open = 0;
    let most = 0;
    let runs = 0;
    const addon = defineAddon({
      ...base,
      onInstalled: { start: "setup" },
      jobs: {
        // Even a job that allows parallel runs has one open run for the installation.
        setup: job({
          concurrency: "parallel",
          async run() {
            runs++;
            most = Math.max(most, ++open);
            await gate.ready;
            open--;
          },
        }),
      },
    });
    const { send, ended } = await install(addon);
    expect(await send()).toBe(204);
    expect(await send()).toBe(204);
    gate.release();
    expect(await ended()).toBe("succeeded");
    expect([runs, most]).toEqual([1, 1]);
    expect(await send()).toBe(204);
    await ended();
    expect([runs, most]).toEqual([2, 1]);
  });

  it("ends the wait when the add-on is removed", async () => {
    const onError = vi.fn();
    const seen: unknown[] = [];
    const addon = defineAddon({
      ...base,
      onInstalled: { start: "setup" },
      jobs: {
        setup: job({
          uses: ["workspaces.get"],
          run: (ctx) => ctx.clockify.workspaces.get().catch((error: unknown) => seen.push(error)),
        }),
      },
    });
    const { send, state, emulator } = await install(addon, { env: { onError } });
    state.gone = true;
    expect(await send()).toBe(204);
    await vi.waitFor(() => expect(state.refused).toBeGreaterThan(0));
    expect((await emulator.sendLifecycle("DELETED")).status).toBe(204);
    await vi.waitFor(() => expect(seen).toHaveLength(1), { timeout: 5_000 });
    const sends = state.refused;
    await new Promise((done) => setTimeout(done, 1_500));
    expect(state.refused).toBe(sends);
  });

  it.each([
    ["without a handler", {}],
    ["with a handler", { onStatusChanged: () => undefined }],
  ])(
    "ends the wait when the add-on is disabled, and sets up when it is enabled, %s of the status",
    async (_, hook) => {
      const addon = defineAddon({
        ...base,
        ...hook,
        onInstalled: { start: "setup" },
        jobs: {
          setup: job({
            uses: ["workspaces.get"],
            run: async (ctx) => (await ctx.clockify.workspaces.get()).id,
          }),
        },
      });
      const { send, state, emulator, ended, marks } = await install(addon);
      state.gone = true;
      expect(await send()).toBe(204);
      await vi.waitFor(() => expect(state.refused).toBeGreaterThan(0));
      const change = async (status: "ACTIVE" | "INACTIVE") =>
        (await emulator.sendLifecycle("STATUS_CHANGED", { status })).status;
      expect(await change("INACTIVE")).toBe(204);
      expect(await ended()).toBe("interrupted");
      expect(await marks()).toBe(1);
      const sends = state.refused;
      state.gone = false;
      expect(await change("ACTIVE")).toBe(204);
      await vi.waitFor(async () => expect(await marks()).toBe(0));
      expect(await ended()).toBe("succeeded");
      expect(state.refused).toBe(sends);
    },
  );

  it("lets a scheduled job wait too when its first check comes right after the installation", async () => {
    const addon = defineAddon({
      ...base,
      jobs: {
        sync: job({
          every: "hour",
          uses: ["workspaces.get"],
          run: async (ctx) => (await ctx.clockify.workspaces.get()).id,
        }),
      },
    });
    const { app, send, state } = await install(addon, { lag: 2 });
    expect(await send()).toBe(204);
    const [outcome] = await app.runSchedules();
    if (outcome.status !== "started") throw new Error("The job did not start.");
    expect((await outcome.completion).status).toBe("succeeded");
    expect(state.refused).toBe(2);
  });

  it("fails a job at once for a 401 after the first minute", async () => {
    let later = 0;
    const addon = defineAddon({
      ...base,
      jobs: {
        sync: job({
          every: "hour",
          uses: ["workspaces.get"],
          run: async (ctx) => (await ctx.clockify.workspaces.get()).id,
        }),
      },
    });
    const { app, send, state } = await install(addon, {
      env: { now: () => Date.now() + later, onError: vi.fn() },
    });
    expect(await send()).toBe(204);
    state.gone = true;
    later = TOKEN_ACTIVATION_MS;
    const [outcome] = await app.runSchedules();
    if (outcome.status !== "started") throw new Error("The job did not start.");
    expect((await outcome.completion).status).toBe("failed");
    expect(state.refused).toBe(1);
  });

  const oneSlot = "one-per-workspace";
  it.each([
    ["all places are taken", { env: { jobOptions: { maxConcurrentJobs: 1 } } }, {}],
    ["another job has the only open run of the workspace", {}, { concurrency: oneSlot }],
  ] as const)(
    "starts the set-up later when %s",
    async (_, { env = {} }: { env?: object }, slot) => {
      const onError = vi.fn();
      const gate = latch();
      let runs = 0;
      const addon = defineAddon({
        ...base,
        onInstalled: { start: "setup" },
        jobs: {
          setup: job({ ...slot, run: () => void runs++ }),
          busy: job({ ...slot, every: "hour", run: () => gate.ready }),
        },
      });
      const { app, send, ended, marks } = await install(addon, { env: { onError, ...env } });
      expect(await send()).toBe(204);
      await ended();
      await vi.waitFor(async () => expect((await app.runSchedules())[0]?.status).toBe("started"));
      // The second installation finds the slot taken, and is answered, since its set-up is stored.
      expect(await send()).toBe(204);
      expect(await marks()).toBe(1);
      expect(runs).toBe(1);
      gate.release();
      await vi.waitFor(() => expect(runs).toBe(2));
      await vi.waitFor(async () => expect(await marks()).toBe(0));
      expect(onError).not.toHaveBeenCalled();
    },
  );

  it("gives its place to other jobs while it waits for the token, and takes one back before it goes on", async () => {
    const gate = latch();
    const order: string[] = [];
    const addon = defineAddon({
      ...base,
      onInstalled: { start: "setup" },
      jobs: {
        setup: job({
          uses: ["workspaces.get"],
          async run(ctx) {
            await ctx.clockify.workspaces.get();
            order.push("setup");
          },
        }),
        busy: job({
          every: "hour",
          async run() {
            await gate.ready;
            order.push("busy");
          },
        }),
      },
    });
    const { app, send, state, ended } = await install(addon, {
      lag: 1,
      env: { jobOptions: { maxConcurrentJobs: 1 } },
    });
    expect(await send()).toBe(204);
    await vi.waitFor(() => expect(state.refused).toBe(1));
    await vi.waitFor(async () => expect((await app.runSchedules())[0]?.status).toBe("started"));
    // Longer than the first wait: the set-up is ready to go on and has no place.
    await new Promise((done) => setTimeout(done, 300));
    expect(order).toEqual([]);
    gate.release();
    expect(await ended()).toBe("succeeded");
    expect(order).toEqual(["busy", "setup"]);
  });

  it("goes on with the token of a repeated INSTALLED", async () => {
    const addon = defineAddon({
      ...base,
      onInstalled: { start: "setup" },
      jobs: {
        setup: job({
          uses: ["workspaces.get"],
          run: async (ctx) => (await ctx.clockify.workspaces.get()).id,
        }),
      },
    });
    const { manifest } = await addon.compile();
    const keys = await generateTestKeys();
    const ids = { workspaceId: "w1", addonId: "a1" };
    const payload = buildInstalledPayload(ids);
    const sign = (claims: object = {}) =>
      signTestToken(keys.privateKey, base.key, { ...ids, ...claims });
    const services = {
      user: payload.addonUserId,
      backendUrl: payload.apiUrl,
      reportsUrl: "https://reports.api.clockify.me",
    };
    const [signature, first, second] = await Promise.all([
      sign(),
      sign({ ...services, issue: 1 }),
      sign({ ...services, issue: 2 }),
    ]);
    const tokens: (string | null)[] = [];
    const db = createSqliteDatabase(":memory:");
    const app = await addon.instantiate({
      parentOrigin,
      publicKey: keys.publicKey,
      db,
      fetch: async (input, init) => {
        const token = new Request(input, init).headers.get("x-addon-token");
        tokens.push(token);
        return token === second ? Response.json({ id: ids.workspaceId, name: "One" }) : refusal();
      },
    });
    onTestFinished(async () => {
      await app.shutdown();
      await db.close();
    });
    const { path } = manifest.lifecycle!.find(({ type }) => type === "INSTALLED")!;
    const send = async (authToken: string) =>
      (await app.handle(createTestLifecycleRequest(signature, { ...payload, authToken }, { path })))
        .status;
    expect(await send(first)).toBe(204);
    await vi.waitFor(() => expect(tokens).toEqual([first]));
    expect(await send(second)).toBe(204);
    const receipts = () => db.run(sql("SELECT status FROM clockify_job_receipts"));
    await vi.waitFor(async () => expect(await receipts()).toEqual([{ status: "succeeded" }]), {
      timeout: 4_000,
    });
    expect(tokens).toEqual([first, second]);
  });

  const route = "Clockify request failed (HTTP 401): /api/v1/workspaces/{}/tags.";
  it.each([
    [
      "a missing scope",
      { code: 401, message: '"Addon with id 64a does not have permission TAG_READ."' },
      `${route} The add-on lacks the scope TAG_READ.`,
    ],
    ["a closed operation", { code: 401, message: "API is not accessible" }, route],
    ["any other 401", { code: 1000, message: "Full authentication is required" }, route],
  ])("sends a call that %s refuses for good once in the first minute", async (_, body, message) => {
    let sends = 0;
    const onError = vi.fn();
    const addon = defineAddon({
      ...base,
      onInstalled: { start: "setup" },
      jobs: { setup: job({ uses: ["tags.list"], run: (ctx) => ctx.clockify.tags.list() }) },
    });
    const { send, ended } = await install(addon, {
      env: {
        onError,
        fetch: async (input) => {
          sends++;
          const answer = Response.json(body, { status: 401 });
          return Object.defineProperty(answer, "url", { value: new Request(input).url });
        },
      },
    });
    expect(await send()).toBe(204);
    expect(await ended()).toBe("failed");
    expect(sends).toBe(1);
    expect(onError.mock.calls.map(([error]) => error.message)).toEqual([message]);
  });

  it("leaves no unhandled rejection when the job catches a refusal of withRawResponse()", async () => {
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    onTestFinished(() => void process.off("unhandledRejection", unhandled));
    const addon = defineAddon({
      ...base,
      onInstalled: { start: "setup" },
      jobs: {
        setup: job({
          uses: ["tags.list"],
          run: (ctx) =>
            ctx.clockify.tags
              .list()
              .withRawResponse()
              .then(
                () => "read",
                () => "refused",
              ),
        }),
      },
    });
    const { send, ended } = await install(addon, {
      env: { fetch: async () => Response.json({ message: "Forbidden" }, { status: 403 }) },
    });
    expect(await send()).toBe(204);
    expect(await ended()).toBe("succeeded");
    await new Promise((done) => setTimeout(done, 20));
    expect(unhandled).not.toHaveBeenCalled();
  });

  it("answers a status change at once when Clockify refuses its token in the first minute", async () => {
    const addon = defineAddon({
      ...base,
      onStatusChanged: {
        uses: ["workspaces.get"],
        handler: async (ctx) => void (await ctx.clockify.workspaces.get()),
      },
    });
    const { send, state, emulator } = await install(addon, { env: { onError: vi.fn() } });
    expect(await send()).toBe(204);
    state.gone = true;
    const { status } = await emulator.sendLifecycle("STATUS_CHANGED", { status: "ACTIVE" });
    expect([status, state.refused]).toEqual([500, 1]);
  });

  it("answers 500 and says why when the set-up can never start", async () => {
    const onError = vi.fn();
    const addon = defineAddon({
      ...base,
      onInstalled: { start: "setup" },
      jobs: { setup: job({ run: () => undefined }), other: job({ run: () => undefined }) },
      onStatusChanged: async (ctx) => void (await ctx.jobs.start("other", { subjectId: "setup" })),
    });
    const { send, ended, emulator, db } = await install(addon, { env: { onError } });
    expect(await send()).toBe(204);
    await ended();
    await db.run(sql("DELETE FROM clockify_job_receipts"));
    await db.run(sql("DELETE FROM clockify_job_leases"));
    await db.run(sql("DELETE FROM clockify_job_subjects"));
    await emulator.sendLifecycle("STATUS_CHANGED", { status: "ACTIVE" });
    await ended();
    expect(await send()).toBe(500);
    expect(onError.mock.calls[0]?.[0].message).toBe(
      "The installation could not start the job setup: conflict.",
    );
  });

  it.each(["a page or an event", "a check of the schedules"])(
    "starts a set-up again that its process left, at %s",
    async (at) => {
      const gate = latch();
      let runs = 0;
      let later = 0;
      const addon = defineAddon({
        ...base,
        onInstalled: { start: "setup" },
        onStatusChanged: () => undefined,
        jobs: { setup: job({ run: () => (runs++ ? undefined : gate.ready) }) },
      });
      const { app, send, ended, marks, emulator, state } = await install(addon, {
        env: { now: () => Date.now() + later, jobOptions: { autoRenew: false } },
      });
      onTestFinished(gate.release);
      expect(await send()).toBe(204);
      // The first process is gone: a second instance has the same database, and the lease ends.
      const second = await addon.instantiate({
        parentOrigin,
        publicKey: emulator.publicKeyPem,
        db: app.stores.db!,
        fetch: emulator.fetch,
        now: () => Date.now() + later,
      });
      onTestFinished(() => second.shutdown());
      expect(await marks()).toBe(1);
      later = 600_000;
      if (at === "a check of the schedules") await second.runSchedules();
      else {
        state.app = second;
        const { status } = await emulator.sendLifecycle("STATUS_CHANGED", { status: "ACTIVE" });
        expect(status).toBe(204);
      }
      await vi.waitFor(() => expect(runs).toBe(2));
      expect(await ended()).toBe("succeeded");
      expect(await marks()).toBe(0);
    },
  );

  it("goes on in later invocations when D1's query limit stops it", async () => {
    const LIMIT = 60;
    const steps = 80;
    const d1 = countedD1();
    const clock = { now: Date.now() };
    const starts: number[] = [];
    const addon = defineAddon({
      ...base,
      store: "d1",
      onInstalled: { start: "setup" },
      jobs: {
        setup: job({
          async run({ storage }) {
            const from = (await storage.get<number>("progress", "step"))?.value ?? 0;
            starts.push(from);
            for (let step = from; step < steps; step++)
              await storage.put("progress", "step", step + 1);
          },
        }),
      },
    });
    const { waitUntil, finished } = background();
    const { app, state, send, marks, ended } = await install(addon, {
      db: d1.db,
      env: { now: () => clock.now, onError: () => undefined },
    });
    state.app = { fetchHandler: (request) => app.fetchHandler(request, waitUntil) };
    d1.invocation(LIMIT);
    expect(await send()).toBe(204);
    await finished();
    // The limit also refuses the query that would store how the run ended, and the next check takes the job over.
    for (let checks = 0; checks < 10 && starts.length < 10; checks++) {
      d1.invocation();
      if (!(await marks())) break;
      clock.now += 1_440 * 60_000;
      d1.invocation(LIMIT);
      await app.runSchedules({ waitUntil }).catch(() => undefined);
      await finished();
    }
    d1.invocation();
    expect(await marks()).toBe(0);
    expect(await ended()).toBe("succeeded");
    // Each run went on where the one before it stopped.
    expect(starts.length).toBeGreaterThan(1);
    expect(starts).toEqual([...new Set(starts)].sort((a, b) => a - b));
  });

  const noop = () => undefined;
  it.each<[object, string]>([
    [{ start: "absent" }, "onInstalled starts an unknown job absent."],
    [{ start: "setup", handler: noop }, "onInstalled has both start and a handler."],
    [
      { uses: ["workspaces.get"], handler: noop },
      "onInstalled cannot have uses: Clockify refuses the new installation token until the add-on has answered INSTALLED. Do the work in a job",
    ],
    [
      { start: "once" },
      "Job once: kind go must also start from done, bad, stopped to run at each installation.",
    ],
  ])("refuses %j", (onInstalled, message) => {
    const states = {
      states: ["open", "busy", "done", "bad", "stopped"],
      initial: "open",
      open: ["open", "busy"],
      moves: { open: ["busy"], busy: ["done", "bad", "stopped"], done: [], bad: [], stopped: [] },
      kinds: {
        go: {
          from: ["open"],
          running: "busy",
          succeeded: "done",
          failed: "bad",
          interrupted: "stopped",
        },
      },
    };
    const addon = defineAddon({
      ...base,
      onInstalled: onInstalled as never,
      jobs: { setup: { run: () => undefined }, once: { states, run: () => undefined } },
    });
    expect(() => addon.compile({ operations: [] })).toThrow(message);
  });
});

describe("a set-up that failed", { timeout: 20_000 }, () => {
  const MINUTE = 60_000;
  const down = () => Response.json({ message: "Internal Server Error" }, { status: 500 });
  const noScope = () =>
    Response.json(
      { code: 401, message: "Addon with id 64a does not have permission TAG_WRITE." },
      { status: 401 },
    );

  /**
   * An add-on with a set-up that adds a tag, installed while Clockify gives `answer`. Only the test and a run move its
   * clock: each run takes 20 seconds.
   */
  async function failedSetup(answer: () => Response) {
    const onError = vi.fn();
    const clock = { now: Date.now() };
    let runs = 0;
    const addon = defineAddon({
      ...base,
      onInstalled: { start: "setup" },
      onStatusChanged: () => undefined,
      actions: {
        setup: action({
          async handler({ jobs }) {
            const { status } = await jobs.start("setup", { subjectId: "setup" });
            return { status };
          },
        }),
        // An action with `start` in the spec does this.
        plain: action({
          async handler({ jobs }) {
            const { status } = await jobs.start("setup");
            return { status };
          },
        }),
      },
      jobs: {
        setup: job({
          uses: ["tags.create"],
          async run(ctx) {
            runs++;
            clock.now += 20_000;
            // Unlike a read, a write is not sent again when Clockify answers 500.
            await ctx.clockify.tags.create({ name: "Travel" });
          },
        }),
        other: job({ run: () => undefined }),
      },
    });
    const env = { onError, now: () => clock.now };
    const context = await install(addon, { env });
    const { app, db, emulator, clockify, state, ids, send, ended } = context;
    const { waitUntil, finished } = background();
    state.app = { fetchHandler: (request) => app.fetchHandler(request, waitUntil) };
    /** One check of the schedules, with all that it starts. */
    const check = async (instance = app) => {
      const { waitUntil, finished } = background();
      await instance.runSchedules({ waitUntil });
      await finished();
    };
    /** Another process with the same database. */
    const another = async (database: SqlDatabase = db) => {
      const instance = await addon.instantiate({
        parentOrigin,
        publicKey: emulator.publicKeyPem,
        db: database,
        fetch: clockify,
        ...env,
      });
      onTestFinished(() => instance.shutdown());
      return instance;
    };
    /** Run another job, of this installation or of one more in the same process. */
    const otherJob = async (workspaceId = ids.workspaceId) => {
      const bind = () => Promise.resolve({} as never);
      const jobs = app.jobs.forInstallation({ ...ids, workspaceId }, bind, waitUntil);
      expect((await jobs.start("other")).status).toBe("started");
      await finished();
    };
    const press = async (button: "setup" | "plain") => {
      const pressed = await emulator.sendFromComponent(`/actions/${button}`, { method: "POST" });
      expect(await pressed.json()).toEqual({ status: "started" });
      await finished();
    };
    const triggers = {
      "the next event": async () => {
        const event = await emulator.sendLifecycle("STATUS_CHANGED", { status: "ACTIVE" });
        expect(event.status).toBe(204);
        await finished();
      },
      "a check of the schedules": () => check(),
      "the end of another job": () => otherJob(),
    };
    /** Install the add-on, and wait until its set-up has failed. */
    const installed = async () => {
      expect(await send()).toBe(204);
      expect(await ended()).toBe("failed");
      await finished();
    };
    state.answer = answer;
    await installed();
    return {
      ...context,
      onError,
      clock,
      check,
      installed,
      another,
      otherJob,
      press,
      triggers,
      runs: () => runs,
    };
  }

  it.each(["the next event", "a check of the schedules", "the end of another job"] as const)(
    "starts again at %s after its pause, until a run succeeds",
    async (name) => {
      const { triggers, clock, state, runs, marks, onError } = await failedSetup(down);
      const trigger = triggers[name];
      await trigger();
      expect(runs()).toBe(1);
      clock.now += 5 * MINUTE;
      await trigger();
      expect(runs()).toBe(2);
      // The second pause is longer.
      clock.now += 5 * MINUTE;
      await trigger();
      expect(runs()).toBe(2);
      expect(onError).toHaveBeenCalledTimes(2);
      state.answer = undefined;
      clock.now += 5 * MINUTE;
      await trigger();
      expect(runs()).toBe(3);
      expect(await marks()).toBe(0);
      clock.now += 1_440 * MINUTE;
      await trigger();
      expect(runs()).toBe(3);
      expect(onError).toHaveBeenCalledTimes(2);
    },
  );

  it.each([
    ["ends the tries when the subject is the job", "setup", 0],
    ["leaves the next try when the subject is another one", "plain", 1],
  ] as const)(
    "starts at once when an admin presses a button, which %s",
    async (_, button, left) => {
      const { state, clock, press, check, runs, marks } = await failedSetup(noScope);
      // The scope is granted now, and the next try would come a day later.
      state.answer = undefined;
      await check();
      expect(runs()).toBe(1);
      await press(button);
      expect(runs()).toBe(2);
      expect(await marks()).toBe(left);
      clock.now += 1_440 * MINUTE;
      await check();
      expect(runs()).toBe(2 + left);
    },
  );

  it("is among the runs that a check of the schedules returns", async () => {
    const { app, clock, state } = await failedSetup(down);
    expect(await app.runSchedules()).toEqual([]);
    state.answer = undefined;
    clock.now += 5 * MINUTE;
    const [outcome, ...others] = await app.runSchedules();
    if (outcome.status !== "started") throw new Error("The set-up did not start.");
    expect(outcome.job).toBe("setup");
    expect((await outcome.completion).status).toBe("succeeded");
    expect(others).toEqual([]);
  });

  it("ends before the twin's runSchedules() does", async () => {
    let answer: (() => Response) | undefined = down;
    const addon = defineAddon({
      ...base,
      onInstalled: { start: "setup" },
      jobs: {
        setup: job({
          uses: ["tags.create"],
          run: async (ctx) => (await ctx.clockify.tags.create({ name: "Travel" })).name,
        }),
      },
    });
    const twin = await openTwin({
      addon,
      emulate: emulateAddon,
      database: async () => ({ db: createSqliteDatabase(":memory:") }),
      transport: async (request, next) => answer?.() ?? next(request),
      env: { onError: vi.fn() },
    });
    onTestFinished(() => twin.close());
    expect(await twin.finished("setup")).toBe("failed");
    answer = undefined;
    expect(await twin.runSchedules()).toEqual([
      { job: "setup", status: "succeeded", result: "Travel" },
    ]);
    expect(await twin.runSchedules()).toEqual([]);
  });

  it.each([
    [
      "with pauses that double up to a day while Clockify is down",
      down,
      [5, 10, 20, 40, 80, 160, 320, 640, 1_280, 1_440, 1_440],
      "Clockify request failed (HTTP 500): POST /workspaces/{workspaceId}/tags.",
    ],
    [
      "once a day while a scope is missing, and the report names the scope",
      noScope,
      [1_440, 1_440],
      "Clockify request failed (HTTP 401): POST /workspaces/{workspaceId}/tags. The add-on lacks the scope TAG_WRITE.",
    ],
  ])("starts again %s", async (_, answer, pauses, message) => {
    const { check, clock, runs, onError } = await failedSetup(answer);
    const start = clock.now - 20_000;
    const starts = [0];
    const end = pauses.reduce((sum, pause) => sum + pause);
    for (let minute = 5; minute <= end; minute += 5) {
      const before = runs();
      clock.now = start + minute * MINUTE;
      await check();
      if (runs() > before) starts.push(minute);
    }
    const waits = starts.slice(1).map((minute, index) => minute - starts[index]!);
    expect(waits).toEqual(pauses);
    expect(new Set(onError.mock.calls.map(([error]) => error.message))).toEqual(new Set([message]));
    expect(onError).toHaveBeenCalledTimes(pauses.length + 1);
  });

  it("has one try for each pause when two processes check at the same time", async () => {
    // The second process stops before its first query, then before its second one, and so on. The first process does its
    // whole check meanwhile.
    for (let query = 1, stopped = true; stopped; query++) {
      const { db, another, check, clock, runs } = await failedSetup(down);
      const stop = latch();
      const go = latch();
      let left = Infinity;
      const step = async () => {
        if (--left) return;
        stop.release();
        await go.ready;
      };
      const second = await another({
        dialect: db.dialect,
        run: (statement) => step().then(() => db.run(statement)),
        atomic: (statements) => step().then(() => db.atomic(statements)),
      });
      clock.now += 5 * MINUTE;
      left = query;
      const checked = check(second).then(() => false);
      stopped = await Promise.race([stop.ready.then(() => true), checked]);
      await check();
      go.release();
      await checked;
      expect([query, runs()]).toEqual([query, 2]);
    }
  });

  it("goes on with its pauses in another process", async () => {
    const { app, another, check, clock, runs, state, marks } = await failedSetup(down);
    clock.now += 5 * MINUTE;
    await check();
    expect(runs()).toBe(2);
    await app.shutdown();
    const second = await another();
    clock.now += 5 * MINUTE;
    await check(second);
    expect(runs()).toBe(2);
    state.answer = undefined;
    clock.now += 5 * MINUTE;
    await check(second);
    expect(runs()).toBe(3);
    expect(await marks()).toBe(0);
  });

  it("ends when the add-on is removed during the pause", async () => {
    const setup = await failedSetup(down);
    const { app, emulator, ids, state, clock, check, otherJob, runs, onError } = setup;
    const { installations } = app.stores;
    const installation = (await installations.load(ids.workspaceId, ids.addonId))!;
    await installations.save({ ...installation, workspaceId: "another" });
    expect((await emulator.sendLifecycle("DELETED")).status).toBe(204);
    state.answer = undefined;
    clock.now += 5 * MINUTE;
    await check();
    await otherJob("another");
    expect(runs()).toBe(1);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(await app.residualData(ids)).toEqual({});
  });

  it("starts at once when Clockify installs the add-on again, and counts its pauses anew", async () => {
    const { installed, check, clock, runs } = await failedSetup(down);
    clock.now += 5 * MINUTE;
    await check();
    expect(runs()).toBe(2);
    await installed();
    expect(runs()).toBe(3);
    clock.now += 5 * MINUTE;
    await check();
    expect(runs()).toBe(4);
  });

  const lateRuns = [
    { end: "succeeds", fails: false, change: /^DELETE FROM clockify_addon_data/ },
    { end: "fails", fails: true, change: /^UPDATE clockify_addon_data/ },
  ];
  it.for(
    (["sqlite", "postgres"] as const).flatMap((store) =>
      lateRuns.map((late) => ({ store, ...late })),
    ),
  )(
    "leaves the set-up of a new installation alone when the run before a reinstall $end late, on $store",
    async ({ store, fails, change }, { skip }) => {
      if (store === "postgres" && !postgresUrl) return skip("needs CLOCKIFY_TEST_POSTGRES_URL");
      const onError = vi.fn();
      let runs = 0;
      const addon = defineAddon({
        ...base,
        store,
        onInstalled: { start: "setup" },
        jobs: {
          setup: job({
            run() {
              if (++runs === 1 && fails) throw new Error("Broken.");
            },
          }),
        },
      });
      const { manifest } = await addon.compile();
      const keys = await generateTestKeys();
      const ids = { workspaceId: "w1", addonId: "a1" };
      const payload = buildInstalledPayload(ids);
      const [signature, authToken] = await Promise.all([
        signTestToken(keys.privateKey, base.key, ids),
        signTestToken(keys.privateKey, base.key, {
          ...ids,
          user: payload.addonUserId,
          backendUrl: payload.apiUrl,
          reportsUrl: "https://reports.api.clockify.me",
        }),
      ]);
      const db = await ownDatabase(store);
      const app = await addon.instantiate({
        parentOrigin,
        publicKey: keys.publicKey,
        db,
        fetch: () => Promise.reject(new Error("No request.")),
        onError,
      });
      onTestFinished(() => app.shutdown());
      const send = async (type: "INSTALLED" | "DELETED") => {
        const { path } = manifest.lifecycle!.find((event) => event.type === type)!;
        const request = createTestLifecycleRequest(signature, { ...payload, authToken }, { path });
        expect((await app.handle(request)).status).toBe(204);
      };
      const write = db.run.bind(db);
      const marks = async () =>
        (
          await write(
            sql("SELECT value_json FROM clockify_addon_data WHERE collection = 'kit/setup'"),
          )
        ).map((row) => JSON.parse(String(row.value_json)) as unknown);
      let left: unknown;
      vi.spyOn(db, "run").mockImplementation(async (statement) => {
        const late = !left && change.test(statement.sql.trim());
        if (!late || !statement.params.includes("kit/setup")) return write(statement);
        left = "The add-on is installed again.";
        // The run has checked that it owns its job. Before it writes, the add-on is removed and installed again.
        await send("DELETED");
        await send("INSTALLED");
        const rows = await write(statement);
        left = await marks();
        return rows;
      });
      await send("INSTALLED");
      await vi.waitFor(() => expect(left).toEqual([{ tries: 0, nextAt: 0 }]));
      // The new installation has no set-up yet, and only its mark starts one.
      await vi.waitFor(async () => {
        await app.runSchedules();
        expect([runs, await marks()]).toEqual([2, []]);
      });
      const ofJobs = onError.mock.calls.filter(([, { source }]) => source === "job");
      expect(ofJobs).toHaveLength(fails ? 1 : 0);
    },
  );

  it("stays finished when a later run of the same job fails", async () => {
    const clock = { now: Date.now() };
    let broken = false;
    const addon = defineAddon({
      ...base,
      onInstalled: { start: "sync" },
      jobs: {
        sync: job({
          every: "hour",
          run() {
            if (broken) throw new Error("Broken.");
          },
        }),
      },
    });
    const env = { onError: vi.fn(), now: () => clock.now };
    const { app, send, ended, marks } = await install(addon, { env });
    expect(await send()).toBe(204);
    expect(await ended("sync")).toBe("succeeded");
    broken = true;
    clock.now += 60 * MINUTE;
    const [outcome] = await app.runSchedules();
    if (outcome.status !== "started") throw new Error("The job did not start.");
    expect((await outcome.completion).status).toBe("failed");
    expect(await marks()).toBe(0);
  });
});

it("waits 100 ms first, and gives up after the limit when the add-on's clock stands still", async () => {
  vi.useFakeTimers();
  onTestFinished(() => void vi.useRealTimers());
  const error = new UnauthorizedError({ code: 4017, message: "Token is not valid" });
  const get = vi.fn(() => ({ withRawResponse: () => Promise.reject(error) }));
  const client = awaitActivation(
    { workspace: { workspaces: { get } }, token: "a", installedAt: 0 },
    (current) => Promise.resolve(current),
    () => 0,
    (ms) => new Promise((done) => setTimeout(done, ms)),
  );
  const call = expect(client.workspaces.get()).rejects.toBe(error);
  await vi.advanceTimersByTimeAsync(99);
  expect(get).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(get).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(TOKEN_ACTIVATION_MS - 101);
  const sends = get.mock.calls.length;
  await vi.advanceTimersByTimeAsync(1);
  await call;
  expect(get.mock.calls.length).toBe(sends + 1);
  expect(sends).toBeLessThan(20);
});
