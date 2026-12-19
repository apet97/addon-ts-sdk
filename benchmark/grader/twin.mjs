// Grading harness shared by every hidden test. It starts the add-on under test as an HTTP
// process, backs it with the testkit twin (emulateAddon) and exposes what a test may observe:
// the workspace state, the add-on's pages and its JSON views and actions. It never reads the
// add-on's source.
import { spawn } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const benchRoot =
  process.env.BENCH_ROOT ?? resolve(import.meta.dirname, "..", "..");
const testkit = (name) =>
  import(
    pathToFileURL(
      join(benchRoot, "node_modules/@apet97/clockify115-testkit/dist", name),
    ).href
  );

/** Defects are counted by these categories in the results table. */
export const CATEGORIES = Object.freeze([
  "setup", // the add-on did not start or serve a manifest
  "manifest", // scopes, webhooks, components or lifecycle declarations
  "lifecycle", // install, settings, status, uninstall
  "auth", // signature, token and role checks
  "read", // wrong data read or rendered
  "write", // missing, wrong or duplicated workspace writes
  "webhook", // event handling and idempotency
  "job", // scheduled or on-demand batch work
  "money", // rates, amounts and currency
  "time", // time zones, ranges and durations
  "resilience", // rate limits and transient faults
]);
// "harness" marks a failure of the test's own setup against the twin: a benchmark defect.

function freePort() {
  return new Promise((done, fail) => {
    const server = createServer();
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => done(port));
    });
  });
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

function startProcess(dir, env, log) {
  const command = process.env.BENCH_START_COMMAND ?? "npm start --silent";
  const child = spawn(command, {
    cwd: dir,
    shell: true,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      TMPDIR: process.env.TMPDIR,
      npm_config_cache: process.env.npm_config_cache,
      npm_config_offline: "true",
      NODE_ENV: "test",
      ...env,
    },
  });
  child.stdout.on("data", (chunk) => log.push(String(chunk)));
  child.stderr.on("data", (chunk) => log.push(String(chunk)));
  return child;
}

function stopProcess(child) {
  if (!child || child.exitCode !== null) return Promise.resolve();
  return new Promise((done) => {
    const timer = setTimeout(() => {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {}
      done();
    }, 3000);
    child.once("exit", () => {
      clearTimeout(timer);
      done();
    });
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      clearTimeout(timer);
      done();
    }
  });
}

async function waitForManifest(url, child, log, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null)
      throw setupError(
        `The add-on exited with code ${child.exitCode} before serving /manifest.`,
        log,
      );
    try {
      const response = await fetch(url + "/manifest");
      if (response.ok) return await response.json();
    } catch {}
    await sleep(200);
  }
  throw setupError(
    `The add-on did not serve /manifest within ${timeoutMs} ms.`,
    log,
  );
}

function setupError(message, log) {
  const error = new Error(
    message + "\n--- add-on output (tail) ---\n" + log.join("").slice(-3000),
  );
  error.category = "setup";
  return error;
}

function environment({ port, origin, publicKey, dataDir }) {
  mkdirSync(dataDir, { recursive: true });
  return {
    PORT: String(port),
    ADDON_BASE_URL: `http://127.0.0.1:${port}`,
    ALLOW_LOCAL_REQUEST_ORIGIN: "true",
    CLOCKIFY_PUBLIC_KEY: publicKey,
    CLOCKIFY_PARENT_ORIGIN: origin,
    CLOCKIFY_LOCAL_ORIGIN: origin,
    DEVELOPER_MODE: "true",
    DATA_DIR: dataDir,
  };
}

/**
 * Open a twin for the add-on in BENCH_ADDON_DIR. Options pass to the testkit emulator:
 * role, plan, currency, timeZone, seed, scenarios, faults, webhookRetryMs.
 *
 * `clock: "real"` (the default) moves the twin's clock with real time, as Clockify's does, so its
 * per-second rate limit refills and an add-on that waits and retries after a 429 recovers.
 * `clock: "manual"` leaves it still until the test calls `twin.emulator.advance`. Either way,
 * calls to `advance` run one at a time. Injected faults (`emulator.inject`) count requests, not
 * time, so deliberate 429 tests stay deterministic.
 */
export async function openTwin(options = {}) {
  const dir = resolve(options.dir ?? process.env.BENCH_ADDON_DIR ?? ".");
  const { emulateAddon } = await testkit("index.mjs");
  const log = [];
  const dataRoot = mkdtempSync(join(tmpdir(), "bench-data-"));
  const emulatorPort = await freePort();
  const origin = `http://127.0.0.1:${emulatorPort}`;
  const port = await freePort();
  const addonUrl = `http://127.0.0.1:${port}`;

  // The emulator signs with a key it creates from the manifest, so read the manifest first
  // from a throwaway start with an unrelated key.
  const probeKey = generateKeyPairSync("rsa", { modulusLength: 2048 })
    .publicKey.export({ format: "pem", type: "spki" })
    .toString();
  let child = startProcess(
    dir,
    environment({
      port,
      origin,
      publicKey: probeKey,
      dataDir: join(dataRoot, "probe"),
    }),
    log,
  );
  let manifest;
  try {
    manifest = await waitForManifest(addonUrl, child, log);
  } finally {
    await stopProcess(child);
  }
  if (!manifest || typeof manifest.key !== "string")
    throw setupError("GET /manifest has no key.", log);

  const {
    role = "owner",
    plan = "PRO",
    seed,
    scenarios,
    faults,
    currency,
    timeZone,
    webhookRetryMs,
    now,
  } = options;
  let emulator;
  try {
    emulator = emulateAddon({
      manifest,
      addonUrl,
      role,
      plan,
      dispatchTimeoutMs: 20_000,
      ...(seed && { seed }),
      ...(scenarios && { scenarios }),
      ...(faults && { faults }),
      ...(currency && { currency }),
      ...(timeZone && { timeZone }),
      ...(webhookRetryMs && { webhookRetryMs }),
      ...(now && { now }),
    });
  } catch (error) {
    const wrapped = new Error(
      "The twin refused the manifest: " + error.message,
    );
    wrapped.category = "manifest";
    throw wrapped;
  }
  await emulator.listen(emulatorPort);
  const clock = realTimeClock(emulator, options.clock ?? "real");
  child = startProcess(
    dir,
    environment({
      port,
      origin,
      publicKey: emulator.publicKeyPem,
      dataDir: join(dataRoot, "run"),
    }),
    log,
  );
  await waitForManifest(addonUrl, child, log);

  const api = origin + "/api/v1";
  const workspace = `/workspaces/${emulator.workspaceId}`;
  async function body(response) {
    const text = await response.text();
    try {
      return text ? JSON.parse(text) : undefined;
    } catch {
      return text;
    }
  }
  const twin = {
    manifest,
    emulator,
    origin,
    addonUrl,
    workspaceId: emulator.workspaceId,
    userId: emulator.userId,
    log,
    /** The workspace as the owner sees it, through the twin's REST API. */
    async user(method, path, payload) {
      const response = await emulator.fetch(
        api + path.replace("{ws}", workspace),
        {
          method,
          headers: { "content-type": "application/json" },
          ...(payload !== undefined && { body: JSON.stringify(payload) }),
        },
      );
      return { status: response.status, body: await body(response) };
    },
    async install() {
      return lifecycleStatus(
        "install",
        await emulator.sendLifecycle("INSTALLED"),
      );
    },
    async settings(settings) {
      return lifecycleStatus(
        "settings",
        await emulator.sendLifecycle("SETTINGS_UPDATED", { settings }),
      );
    },
    async status(status) {
      return lifecycleStatus(
        "status",
        await emulator.sendLifecycle("STATUS_CHANGED", { status }),
      );
    },
    async uninstall() {
      return lifecycleStatus(
        "uninstall",
        await emulator.sendLifecycle("DELETED"),
      );
    },
    /** Open the add-on's component as Clockify frames it. */
    async page(path, opts) {
      const response = await emulator.sendComponent(path, opts);
      return { status: response.status, html: await response.text() };
    },
    /** Call a view (GET) or action (POST) as the component's own script does. */
    async call(
      path,
      { method = "GET", body: payload, role: viewerRole, timezone } = {},
    ) {
      const response = await emulator.sendFromComponent(path, {
        method,
        ...(method === "POST" && { body: payload ?? {} }),
        ...(viewerRole && { role: viewerRole }),
        ...(timezone && { timezone }),
      });
      return {
        status: response.status,
        headers: response.headers,
        body: await body(response),
      };
    },
    /** A write the test itself needs. A refusal is a defect of the benchmark, not the add-on. */
    async create(path, payload) {
      const result = await twin.user("POST", path, payload);
      if (result.status !== 201)
        throw Object.assign(
          new Error(
            `[harness] POST ${path} answered ${result.status}: ${JSON.stringify(result.body)}`,
          ),
          {
            category: "harness",
          },
        );
      return result.body;
    },
    createEntry(payload, user) {
      return twin.create(
        user ? `{ws}/user/${user}/time-entries` : "{ws}/time-entries",
        payload,
      );
    },
    /** Index into emulator.requests, for counting the calls made after a point. */
    mark() {
      return emulator.requests.length;
    },
    /** Requests the twin received since a mark, optionally for one action such as "tags.create". */
    since(mark, action) {
      return emulator.requests
        .slice(mark)
        .filter((request) => action === undefined || request.action === action);
    },
    /** Deliver the last delivery of an event again, with the same payload and idempotency key. */
    async replay(eventType) {
      const event = [...emulator.events]
        .reverse()
        .find((item) => item.eventType === eventType);
      if (!event)
        throw Object.assign(
          new Error(`[webhook] no ${eventType} delivery to replay`),
          { category: "webhook" },
        );
      const key = event.attempts[0]?.id ?? event.id;
      const response = await emulator.sendWebhook(
        eventType,
        JSON.parse(event.requestBody),
        { idempotencyKey: key },
      );
      return response.status;
    },
    /** POST a delivery straight to the add-on with a forged or missing signature. */
    async forge(eventType, payload, signature = "forged.signature.value") {
      const hook = (manifest.webhooks ?? []).find(
        (item) => item.event === eventType,
      );
      if (!hook)
        throw Object.assign(new Error(`[manifest] no ${eventType} webhook`), {
          category: "manifest",
        });
      const path = hook.url ? new URL(hook.url, addonUrl).pathname : hook.path;
      const response = await fetch(addonUrl + path, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "clockify-webhook-event-type": eventType,
          ...(signature && { "clockify-signature": signature }),
        },
        body: JSON.stringify(payload),
      });
      await response.arrayBuffer().catch(() => {});
      return response.status;
    },
    entry(id) {
      return emulator.state.entries.find((row) => row.id === id);
    },
    tags(name) {
      return emulator.state.tags.filter(
        (row) => name === undefined || row.name === name,
      );
    },
    async settle(ms = 300) {
      await sleep(ms);
    },
    async close() {
      try {
        await clock.stop();
        await stopProcess(child);
      } finally {
        await emulator.close?.();
        rmSync(dataRoot, { recursive: true, force: true });
      }
    },
  };
  return twin;
}

/**
 * Serialise `emulator.advance` (the testkit refuses overlapping advances) and, in "real" mode,
 * advance the clock by the real time elapsed, every 100 ms.
 */
function realTimeClock(emulator, mode) {
  if (mode !== "real" && mode !== "manual")
    throw new TypeError('openTwin clock must be "real" or "manual".');
  const advance = emulator.advance;
  let queue = Promise.resolve();
  emulator.advance = (ms) => {
    const step = queue.then(() => advance(ms));
    queue = step.catch(() => {});
    return step;
  };
  if (mode === "manual") return { stop: () => queue };
  let last = Date.now();
  let busy = false;
  const timer = setInterval(() => {
    if (busy) return;
    const now = Date.now();
    const elapsed = now - last;
    if (elapsed <= 0) return;
    last = now;
    busy = true;
    emulator
      .advance(elapsed)
      .catch(() => {})
      .finally(() => (busy = false));
  }, 100);
  timer.unref();
  return {
    stop() {
      clearInterval(timer);
      return queue;
    },
  };
}

async function lifecycleStatus(name, response) {
  await response.arrayBuffer().catch(() => {});
  if (response.status < 200 || response.status > 299) {
    const error = new Error(`[lifecycle] ${name} answered ${response.status}`);
    error.category = "lifecycle";
    throw error;
  }
  return response.status;
}

/** Tag an assertion with a defect category: `await check("money", () => assert...)`. */
export async function check(category, fn) {
  try {
    return await fn();
  } catch (error) {
    error.category ??= category;
    error.message = `[${category}] ${error.message}`;
    throw error;
  }
}

/** Retry `fn` until it stops throwing or `ms` pass; rethrow the last failure. */
export async function eventually(fn, ms = 5000) {
  const deadline = Date.now() + ms;
  for (;;) {
    try {
      return await fn();
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await sleep(150);
    }
  }
}

/** Find a manifest webhook registration by event. */
export function webhookFor(manifest, event) {
  return (manifest.webhooks ?? []).find((hook) => hook.event === event);
}
