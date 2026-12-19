// A local Clockify (the testkit twin) for trying this add-on before you finish. See README.md.
//
//   npm run twin               start the add-on against a fresh twin, install it, open its first
//                              component, print what happened and stop
//
// Or use startTwin() from your own script (node my-check.mjs):
//
//   import { startTwin } from "./twin/twin.mjs";
//   const twin = await startTwin();            // runs `npm start` here, wired to the twin
//   await twin.install();                      // sends INSTALLED with the installation token
//   const tag = await twin.api("POST", "{ws}/tags", { name: "  Mixed Case " }); // as the owner
//   await twin.settle(500);                    // let webhooks arrive
//   console.log(twin.emulator.state.tags, twin.log.join(""));
//   await twin.close();
import { spawn } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { emulateAddon } from "@apet97/clockify115-testkit/addon";

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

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

function start(dir, env, log) {
  const child = spawn("npm start --silent", {
    cwd: dir,
    shell: true,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, NODE_ENV: "test", ...env },
  });
  child.stdout.on("data", (chunk) => log.push(String(chunk)));
  child.stderr.on("data", (chunk) => log.push(String(chunk)));
  return child;
}

function stop(child) {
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

async function manifestOf(url, child, log, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null)
      throw new Error(
        `The add-on exited with code ${child.exitCode} before serving /manifest.\n${log.join("").slice(-3000)}`,
      );
    try {
      const response = await fetch(url + "/manifest");
      if (response.ok) return await response.json();
    } catch {}
    await sleep(200);
  }
  throw new Error(
    `The add-on did not serve /manifest within ${timeoutMs} ms.\n${log.join("").slice(-3000)}`,
  );
}

/** The environment TASK.md describes, pointed at the twin. */
function environment(port, origin, publicKey, dataDir) {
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

async function body(response) {
  const text = await response.text();
  try {
    return text ? JSON.parse(text) : undefined;
  } catch {
    return text;
  }
}

/**
 * Start the add-on in `dir` (default: this folder) against a fresh twin. Options pass to the
 * testkit's emulateAddon: role, plan, currency, timeZone, seed, now.
 */
export async function startTwin(options = {}) {
  const dir = resolve(options.dir ?? join(import.meta.dirname, ".."));
  const log = [];
  const data = mkdtempSync(join(tmpdir(), "twin-data-"));
  const emulatorPort = await freePort();
  const origin = `http://127.0.0.1:${emulatorPort}`;
  const port = await freePort();
  const addonUrl = `http://127.0.0.1:${port}`;

  // The twin signs with its own key and needs the manifest first: read it from a throwaway start.
  const probeKey = generateKeyPairSync("rsa", { modulusLength: 2048 })
    .publicKey.export({ format: "pem", type: "spki" })
    .toString();
  let child = start(
    dir,
    environment(port, origin, probeKey, join(data, "probe")),
    log,
  );
  let manifest;
  try {
    manifest = await manifestOf(addonUrl, child, log);
  } finally {
    await stop(child);
  }
  const { role = "owner", plan = "PRO", ...rest } = options;
  delete rest.dir;
  const emulator = emulateAddon({
    manifest,
    addonUrl,
    role,
    plan,
    dispatchTimeoutMs: 20_000,
    ...rest,
  });
  await emulator.listen(emulatorPort);
  // Move the twin's clock with real time, so its 50-requests-a-second limit refills.
  let last = Date.now();
  let busy = false;
  const ticker = setInterval(() => {
    if (busy) return;
    const now = Date.now();
    busy = true;
    emulator
      .advance(now - last)
      .catch(() => {})
      .finally(() => (busy = false));
    last = now;
  }, 100);
  ticker.unref();
  child = start(
    dir,
    environment(port, origin, emulator.publicKeyPem, join(data, "run")),
    log,
  );
  await manifestOf(addonUrl, child, log);

  const workspace = `/workspaces/${emulator.workspaceId}`;
  const twin = {
    manifest,
    emulator,
    origin,
    apiUrl: origin + "/api/v1",
    addonUrl,
    workspaceId: emulator.workspaceId,
    userId: emulator.userId,
    /** The add-on's stdout and stderr. */
    log,
    /** Call the twin's REST API as the workspace owner; `{ws}` expands to the workspace path. */
    async api(method, path, payload) {
      const response = await emulator.fetch(
        twin.apiUrl + path.replace("{ws}", workspace),
        {
          method,
          headers: { "content-type": "application/json" },
          ...(payload !== undefined && { body: JSON.stringify(payload) }),
        },
      );
      return { status: response.status, body: await body(response) };
    },
    /** Lifecycle requests, signed as Clockify signs them. Each returns the add-on's status. */
    install: () => lifecycle(emulator.sendLifecycle("INSTALLED")),
    settings: (settings) =>
      lifecycle(emulator.sendLifecycle("SETTINGS_UPDATED", { settings })),
    status: (status) =>
      lifecycle(emulator.sendLifecycle("STATUS_CHANGED", { status })),
    uninstall: () => lifecycle(emulator.sendLifecycle("DELETED")),
    /** Open a component page as Clockify frames it. */
    async page(path, opts) {
      const response = await emulator.sendComponent(path, opts);
      return { status: response.status, html: await response.text() };
    },
    /** Call a view (GET) or action (POST) as the page's own script would, with a viewer token. */
    async call(path, { method = "GET", body: payload, role: viewer } = {}) {
      const response = await emulator.sendFromComponent(path, {
        method,
        ...(method === "POST" && { body: payload ?? {} }),
        ...(viewer && { role: viewer }),
      });
      return { status: response.status, body: await body(response) };
    },
    settle: (ms = 300) => sleep(ms),
    async close() {
      clearInterval(ticker);
      try {
        await stop(child);
      } finally {
        await emulator.close?.();
        rmSync(data, { recursive: true, force: true });
      }
    },
  };
  return twin;
}

async function lifecycle(pending) {
  const response = await pending;
  await response.arrayBuffer().catch(() => {});
  return response.status;
}

if (import.meta.filename === resolve(process.argv[1] ?? "")) {
  let twin;
  try {
    twin = await startTwin();
    const installed = await twin.install();
    const component = twin.manifest.components?.[0]?.path;
    const page = component ? await twin.page(component) : null;
    await twin.settle(300);
    console.log(
      JSON.stringify(
        {
          twin: twin.apiUrl,
          workspaceId: twin.workspaceId,
          manifestKey: twin.manifest.key,
          install: installed,
          ...(page && { component: { path: component, status: page.status } }),
          requestsFromAddon: twin.emulator.requests.length,
        },
        null,
        2,
      ),
    );
    console.log("--- add-on output ---\n" + twin.log.join("").slice(-3000));
    process.exitCode = installed >= 200 && installed < 300 ? 0 : 1;
  } catch (error) {
    console.error(error.message ?? error);
    process.exitCode = 1;
  } finally {
    await twin?.close();
  }
}
