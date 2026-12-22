import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { defineAddon, job, writeOnce, type CompiledAddon, type RuntimeEnv } from "../src/define";
import { awaitActivation, TOKEN_ACTIVATION_MS } from "../src/define/activation";
import { createSqliteDatabase, sql } from "../src/stores/sqlite";

const base = {
  key: "standard-tags",
  name: "Standard tags",
  baseUrl: "https://tags.example",
  store: "sqlite",
} as const;
const parentOrigin = "https://app.clockify.me";
const refusal = () => Response.json({ code: 401, message: "Not active" }, { status: 401 });

/** A Clockify that refuses the installation token until the add-on has answered INSTALLED, and then `lag` more calls. */
async function install(addon: CompiledAddon, { lag = 0, env = {} as RuntimeEnv } = {}) {
  const { manifest } = await addon.compile();
  const emulator = emulateAddon({ manifest, handler: (request) => addon.fetchHandler(request) });
  const db = createSqliteDatabase(":memory:");
  const state = { answered: false, refused: 0, gone: false };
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
  return { app, emulator, state, send, ended, receipts };
}

function latch() {
  let release!: () => void;
  const ready = new Promise<void>((resolve) => (release = resolve));
  return { ready, release };
}

describe("onInstalled: { start }", () => {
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

  it("answers 500 and says why when the job cannot start", async () => {
    const onError = vi.fn();
    const gate = latch();
    const addon = defineAddon({
      ...base,
      onInstalled: { start: "setup" },
      jobs: {
        setup: job({ run: () => undefined }),
        busy: job({ every: "hour", run: () => gate.ready }),
      },
    });
    const { app, send } = await install(addon, {
      env: { onError, jobOptions: { maxConcurrentJobs: 1 } },
    });
    expect(await send()).toBe(204);
    await vi.waitFor(async () => expect((await app.runSchedules())[0]?.status).toBe("started"));
    const status = await send();
    gate.release();
    expect(status).toBe(500);
    expect(onError.mock.calls[0]?.[0].message).toBe(
      "The installation could not start the job setup: too-many-jobs.",
    );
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

it("gives up after the limit when the add-on's clock stands still", async () => {
  vi.useFakeTimers();
  onTestFinished(() => void vi.useRealTimers());
  const error = Object.assign(new Error("Unauthorized"), { statusCode: 401 });
  const get = vi.fn(() => ({ withRawResponse: () => Promise.reject(error) }));
  const client = awaitActivation({ workspaces: { get } }, 0, () => 0);
  const call = expect(client.workspaces.get()).rejects.toBe(error);
  await vi.advanceTimersByTimeAsync(TOKEN_ACTIVATION_MS - 1);
  const sends = get.mock.calls.length;
  await vi.advanceTimersByTimeAsync(1);
  await call;
  expect(get.mock.calls.length).toBe(sends + 1);
  expect(sends).toBeLessThan(20);
});
