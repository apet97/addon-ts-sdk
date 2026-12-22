import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

function childHasExited(child) {
  return child.exitCode != null || child.signalCode != null;
}

function defaultKillWindowsTree(pid, signal) {
  const arguments_ = ["/pid", String(pid), "/t"];
  if (signal === "SIGKILL") arguments_.push("/f");
  const result = spawnSync("taskkill", arguments_, { stdio: "ignore" });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`taskkill exited with status ${String(result.status)}.`);
  }
}

export function createChildClosePromise(child) {
  if (childHasExited(child)) {
    return Promise.resolve({
      exitCode: child.exitCode,
      signal: child.signalCode,
    });
  }
  return new Promise((resolve) => {
    child.once("close", (exitCode, signal) => resolve({ exitCode, signal }));
  });
}

function isPositiveInteger(value) {
  return Number.isInteger(value) && value > 0;
}

function processGroupExists(
  processGroupId,
  killProcessGroup = (pid, signal) => process.kill(pid, signal),
) {
  try {
    killProcessGroup(-processGroupId, 0);
    return true;
  } catch (error) {
    if (error?.code === "ESRCH") return false;
    if (error?.code === "EPERM") return true;
    throw error;
  }
}

async function waitForProcessGroupExit(processGroupId, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (processGroupExists(processGroupId)) {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) return false;
    await sleep(Math.min(50, remainingMs));
  }
  return true;
}

export function signalProcessTree(
  child,
  signal,
  {
    platform = process.platform,
    processGroupId,
    killProcessGroup = (pid, sentSignal) => process.kill(pid, sentSignal),
    killWindowsTree = defaultKillWindowsTree,
  } = {},
) {
  const pid = child.pid;
  const signalChild = () => !childHasExited(child) && child.kill(signal);
  try {
    if (platform !== "win32" && isPositiveInteger(processGroupId)) {
      killProcessGroup(-processGroupId, signal);
      return true;
    }
    if (platform === "win32" && isPositiveInteger(pid)) {
      if (childHasExited(child)) return false;
      killWindowsTree(pid, signal);
      return true;
    }
  } catch {
    return signalChild();
  }
  return signalChild();
}

function waitForClose(closed, timeoutMs) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => resolve(false), timeoutMs);
    closed.then(
      () => {
        clearTimeout(timeout);
        resolve(true);
      },
      (error) => {
        clearTimeout(timeout);
        reject(error);
      },
    );
  });
}

export async function terminateChildProcessTree(
  child,
  closed,
  {
    graceMs = 5_000,
    forceMs = 5_000,
    platform = process.platform,
    processGroupId,
    signalTree = signalProcessTree,
    waitForClose: wait = waitForClose,
    waitForProcessGroupExit: waitForGroup = waitForProcessGroupExit,
  } = {},
) {
  const hasProcessGroup =
    platform !== "win32" && isPositiveInteger(processGroupId);
  if (!hasProcessGroup && childHasExited(child)) return;

  const signalOptions = { platform, processGroupId };
  const waitForTreeExit = (timeoutMs) =>
    hasProcessGroup
      ? waitForGroup(processGroupId, timeoutMs)
      : wait(closed, timeoutMs);

  signalTree(child, "SIGTERM", signalOptions);
  if (await waitForTreeExit(graceMs)) return;

  signalTree(child, "SIGKILL", signalOptions);
  if (await waitForTreeExit(forceMs)) return;

  throw new Error(
    hasProcessGroup
      ? `Wrangler process group ${String(processGroupId)} did not exit after SIGKILL within ${forceMs}ms.`
      : `Wrangler process ${String(child.pid ?? "unknown")} did not exit after SIGKILL within ${forceMs}ms.`,
  );
}

function workerDiagnostics(variant, message, body, wranglerOutput) {
  return (
    `${variant.name}: ${message}\n` +
    `Body: ${body}\n` +
    `Wrangler output:\n${wranglerOutput || "(no output captured)"}`
  );
}

export function parseWorkerManifest(body, variant, wranglerOutput) {
  let manifest;
  try {
    manifest = JSON.parse(body);
  } catch (error) {
    throw new Error(
      workerDiagnostics(
        variant,
        "the /manifest response was not valid JSON.",
        body,
        wranglerOutput,
      ),
      { cause: error },
    );
  }

  const expectedLifecycle = variant.features === "all" ? 2 : 0;
  const expectedWebhooks = variant.features === "all" ? 2 : 0;
  if (
    !manifest ||
    typeof manifest !== "object" ||
    !Array.isArray(manifest.components) ||
    !Array.isArray(manifest.lifecycle) ||
    !Array.isArray(manifest.webhooks) ||
    manifest.components.length !== 1 ||
    manifest.lifecycle.length !== expectedLifecycle ||
    manifest.webhooks.length !== expectedWebhooks
  ) {
    throw new Error(
      workerDiagnostics(
        variant,
        "unexpected workerd manifest shape.",
        body,
        wranglerOutput,
      ),
    );
  }

  return manifest;
}

export async function waitForScaffoldManifest(
  origin,
  {
    child,
    readOutput,
    variant,
    publicBaseUrl,
    validateClockifyManifest,
    fetchManifest = fetch,
    signal,
  },
) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    signal?.throwIfAborted();
    if (childHasExited(child))
      throw new Error(
        `${variant.name} exited before readiness.\n${readOutput()}`,
      );
    let response;
    try {
      const timeout = AbortSignal.timeout(1_000);
      response = await fetchManifest(`${origin}/manifest`, {
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
    } catch {
      signal?.throwIfAborted();
      await sleep(100);
      continue;
    }
    const body = await response.text();
    if (response.status !== 200) {
      throw new Error(
        `${variant.name}: /manifest returned HTTP ${response.status}.\n${readOutput()}`,
      );
    }
    const manifest = parseWorkerManifest(body, variant, readOutput());
    if (
      manifest.key !== "replace-with-your-unique-addon-key" ||
      manifest.baseUrl !== publicBaseUrl
    ) {
      throw new Error(
        `${variant.name}: unexpected manifest identity at ${origin}; check for a port collision.`,
      );
    }
    const result = validateClockifyManifest(manifest);
    if (!result.ok)
      throw new Error(`${variant.name}: ${JSON.stringify(result.issues)}`);
    if (childHasExited(child))
      throw new Error(
        `${variant.name} exited during readiness.\n${readOutput()}`,
      );
    return manifest;
  }
  throw new Error(
    `Timed out waiting for ${variant.name} at ${origin}.\n${readOutput()}`,
  );
}

export async function verifySignedScaffold(
  createAddon,
  environment,
  sdk,
  testing,
) {
  const key = "replace-with-your-unique-addon-key";
  const { privateKey, publicKey } = await testing.generateTestKeys();
  const claims = { workspaceId: "ws-test", addonId: "addon-test" };
  const backendUrl = "https://marketplace.example/api";
  const sign = (extra) =>
    testing.signTestToken(privateKey, key, { ...claims, ...extra });
  const lifecycle = await sign({ backendUrl });
  const component = await sign({ theme: "DARK", language: "DE" });
  const token = await testing.signTestToken(privateKey, key, claims, {
    includeExpiration: false,
  });
  const path = "/webhooks/time-entry";
  const stoppedPath = "/webhooks/timer-stopped";
  const installationStore = new sdk.InMemoryClockifyInstallationStore();
  const entered = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const work = [];
  let attempts = 0;
  const deletions = [];
  const stops = [];
  const addon = createAddon(environment, {
    signatureParser: sdk.createClockifySignatureParser(key, { publicKey }),
    installationStore,
    idempotencyStore: new sdk.InMemoryClockifyIdempotencyLeaseStore(),
    onDeleted(payload) {
      deletions.push(payload);
    },
    async onWebhook(payload, verified) {
      if (payload.id === "retry")
        return { status: ++attempts === 1 ? 503 : 204 };
      if (payload.id === "timer") {
        stops.push(payload.timeInterval.end);
        return;
      }
      work.push([payload.id, verified.workspaceId]);
      entered.resolve();
      await finish.promise;
    },
  });
  const payload = testing.buildInstalledPayload({
    ...claims,
    webhooks: [path, stoppedPath].map((route) => ({
      path: environment.PUBLIC_BASE_URL + route,
      webhookType: "ADDON",
      authToken: token,
    })),
  });
  const sendLifecycle = (route, body) =>
    addon.handle(
      testing.createTestLifecycleRequest(lifecycle, body, {
        path: "/lifecycle/" + route,
      }),
    );
  const sendWebhook = (id = "entry") =>
    addon.handle(
      testing.createTestWebhookRequest(
        token,
        "NEW_TIME_ENTRY",
        { id },
        { path },
      ),
    );
  assert.equal((await sendLifecycle("installed", payload)).status, 204);
  const record = await installationStore.load(
    claims.workspaceId,
    claims.addonId,
  );
  assert.equal(record.backendUrl, backendUrl);
  assert.equal(record.authToken, payload.authToken);
  assert.ok(Number.isFinite(record.installedAt));
  const html = await addon.handle(
    testing.createTestComponentRequest(component),
  );
  assert.equal(html.status, 200);
  assert.match(html.body, /lang="de" data-theme="dark"/);
  assert.ok(
    html.headers["content-security-policy"].includes(
      "frame-ancestors " + environment.CLOCKIFY_PARENT_ORIGIN,
    ),
  );
  const running = sendWebhook();
  try {
    await Promise.race([
      entered.promise,
      running.then(({ status }) => {
        throw new Error("Webhook returned before work: " + status);
      }),
    ]);
    assert.equal((await sendWebhook()).status, 503);
    assert.equal(work.length, 1);
  } finally {
    finish.resolve();
  }
  assert.equal((await running).status, 204);
  // An undone deletion sends NEW_TIME_ENTRY with the old ID and body, so a repeated one reaches the handler too.
  assert.equal((await sendWebhook()).status, 204);
  assert.deepEqual(work, [
    ["entry", claims.workspaceId],
    ["entry", claims.workspaceId],
  ]);
  assert.equal((await sendWebhook("retry")).status, 503);
  assert.equal((await sendWebhook("retry")).status, 204);
  assert.equal(attempts, 2);
  // A stopped timer can run again and stop at an earlier end, or with the same body. The handler sees each stop.
  const ends = ["10:00", "11:00", "10:00", "10:00"].map(
    (time) => `2026-11-02T${time}:00Z`,
  );
  for (const end of ends) {
    const stopped = testing.createTestWebhookRequest(
      token,
      "TIMER_STOPPED",
      { id: "timer", timeInterval: { start: "2026-11-02T09:00:00Z", end } },
      { path: stoppedPath },
    );
    assert.equal((await addon.handle(stopped)).status, 204);
  }
  assert.deepEqual(stops, ends);
  const deleted = { ...claims, asUser: payload.asUser };
  assert.equal((await sendLifecycle("deleted", deleted)).status, 204);
  assert.deepEqual(deletions, [deleted]);
  assert.equal(
    await installationStore.load(claims.workspaceId, claims.addonId),
    null,
  );
  assert.equal((await sendWebhook()).status, 401);
}
