// Grading harness shared by every hidden test. It starts the add-on under test as an HTTP
// process, backs it with the testkit twin (emulateAddon) and exposes what a test may observe:
// the workspace state, the add-on's pages and its JSON views and actions. It never reads the
// add-on's source.
import { spawn } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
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

/** An error tagged with its defect category, as the reporter records it. See benchmark/README.md. */
const defect = (category, message) =>
  Object.assign(new Error(`[${category}] ${message}`), { category });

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

/** The runner names this file to keep what the add-on prints, as it comes, also when the grader is killed. */
const serverLog = process.env.BENCH_SERVER_LOG;
/** Characters. An add-on that prints without end must not fill the disk. */
const SERVER_LOG_LIMIT = 5_000_000;
let logged = 0;
function keepOutput(text) {
  if (!serverLog || logged > SERVER_LOG_LIMIT) return;
  logged += text.length;
  appendFileSync(
    serverLog,
    logged > SERVER_LOG_LIMIT ? "\n--- The rest is left out. ---\n" : text,
  );
}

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
  keepOutput("--- npm start ---\n");
  for (const stream of [child.stdout, child.stderr])
    stream.on("data", (chunk) => {
      log.push(String(chunk));
      keepOutput(String(chunk));
    });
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

const setupError = (message, log) =>
  defect(
    "setup",
    message + "\n--- add-on output (tail) ---\n" + log.join("").slice(-3000),
  );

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
 * Give every entry what Clockify returns with it: the time zone of its person, and both rates, which are 0 when none is
 * set. The twin's own entries have no rates, and a report with amounts over their day then answers 501.
 */
function completeEntries({ entries, users }, currency = "USD") {
  for (const row of entries) {
    row.hourlyRate ??= { amount: 0, currency };
    row.costRate ??= { amount: 0, currency };
    const person = users.find(({ id }) => id === row.userId);
    row.timeInterval.timeZone ??= person.settings.timeZone;
  }
}

/**
 * Open a twin for the add-on in BENCH_ADDON_DIR. Options pass to the testkit emulator:
 * role, plan, currency, timeZone, seed, scenarios, faults, webhookRetryMs.
 *
 * No recorded token of Clockify names a time zone, so no token here does. `timeZone` is the one in the owner's Clockify
 * profile; everybody else has UTC there.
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

  const tuning = Object.fromEntries(
    [
      "seed",
      "scenarios",
      "faults",
      "currency",
      "timeZone",
      "webhookRetryMs",
      "now",
    ]
      .map((key) => [key, options[key]])
      .filter(([, value]) => value),
  );
  let emulator;
  try {
    emulator = emulateAddon({
      manifest,
      addonUrl,
      role: options.role ?? "owner",
      plan: options.plan ?? "PRO",
      dispatchTimeoutMs: 20_000,
      ...tuning,
    });
  } catch (error) {
    throw defect("manifest", "The twin refused the manifest: " + error.message);
  }
  completeEntries(emulator.state, options.currency);
  // Clockify refuses the installation token until the add-on has answered INSTALLED. The emulator accepts it at once.
  // Delete this block when the emulator refuses it too.
  const { sendLifecycle } = emulator;
  emulator.sendLifecycle = async (type, ...rest) => {
    if (type === "INSTALLED")
      emulator.inject({
        kind: "expired-token",
        caller: "addon",
        remaining: 10_000,
      });
    try {
      return await sendLifecycle(type, ...rest);
    } finally {
      if (type === "INSTALLED")
        emulator.clearFaults(({ kind }) => kind === "expired-token");
    }
  };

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
    /** The workspace as the owner sees it, through the twin's REST API. A refusal of the twin is a defect of the benchmark. */
    async user(method, path, payload) {
      const response = await emulator.fetch(
        api + path.replace("{ws}", workspace),
        {
          method,
          headers: { "content-type": "application/json" },
          ...(payload !== undefined && { body: JSON.stringify(payload) }),
        },
      );
      const answer = { status: response.status, body: await body(response) };
      if (answer.body?.code === "emulator_unknown")
        throw defect("harness", `${method} ${path}: ${answer.body.message}`);
      return answer;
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
    async page(path, { role: viewerRole } = {}) {
      const response = await emulator.sendComponent(path, {
        ...(viewerRole && { role: viewerRole }),
      });
      return { status: response.status, html: await response.text() };
    },
    /** Call a view (GET) or action (POST) as the component's own script does. */
    async call(path, { method = "GET", body: payload, role: viewerRole } = {}) {
      const response = await emulator.sendFromComponent(path, {
        method,
        ...(method === "POST" && { body: payload ?? {} }),
        ...(viewerRole && { role: viewerRole }),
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
        throw defect(
          "harness",
          `POST ${path} answered ${result.status}: ${JSON.stringify(result.body)}`,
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
      if (!event) throw defect("webhook", `no ${eventType} delivery to replay`);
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
      if (!hook) throw defect("manifest", `no ${eventType} webhook`);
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
  if (!response.ok)
    throw defect("lifecycle", `${name} answered ${response.status}`);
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
