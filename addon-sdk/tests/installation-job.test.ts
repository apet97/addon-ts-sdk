import { UnauthorizedError } from "@apet97/clockify115-sdk/errors";
import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  defineAddon,
  job,
  writeOnce,
  type AddonInstance,
  type CompiledAddon,
  type RuntimeEnv,
} from "../src/define";
import { awaitActivation, TOKEN_ACTIVATION_MS } from "../src/define/activation";
import { createSqliteDatabase, sql } from "../src/stores/sqlite";
import {
  buildInstalledPayload,
  createTestLifecycleRequest,
  generateTestKeys,
  signTestToken,
} from "../src/testing";

const base = {
  key: "standard-tags",
  name: "Standard tags",
  baseUrl: "https://tags.example",
  store: "sqlite",
} as const;
const parentOrigin = "https://app.clockify.me";
/** Clockify's answer to a token that does not work yet, or not any more. */
const refusal = () => Response.json({ code: 4017, message: "Token is not valid" }, { status: 401 });

/** A Clockify that refuses the installation token until the add-on has answered INSTALLED, and then `lag` more calls. */
async function install(addon: CompiledAddon, { lag = 0, env = {} as RuntimeEnv } = {}) {
  const { manifest } = await addon.compile();
  const db = createSqliteDatabase(":memory:");
  const state = {
    answered: false,
    refused: 0,
    gone: false,
    app: undefined as AddonInstance | undefined,
  };
  const emulator = emulateAddon({
    manifest,
    handler: (request) => (state.app ?? addon).fetchHandler(request),
  });
  const app = await addon.ready({
    parentOrigin,
    publicKey: emulator.publicKeyPem,
    db,
    fetch: async (input, init) => {
      if (state.gone || !state.answered || state.refused < lag) {
        state.refused++;
        return refusal();
      }
      return emulator.fetch(input, init);
    },
    ...env,
  });
  onTestFinished(async () => {
    await app.shutdown();
    await emulator.close();
    await db.close();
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
    (
      await db.run(
        sql("SELECT item_key FROM clockify_addon_data WHERE collection = 'clockify:setup'"),
      )
    ).length;
  return { app, db, emulator, state, send, ended, receipts, marks };
}

function latch() {
  let release!: () => void;
  const ready = new Promise<void>((resolve) => (release = resolve));
  return { ready, release };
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
