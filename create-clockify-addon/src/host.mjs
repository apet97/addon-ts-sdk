import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { launchBrowser } from "./browser.mjs";

export const HOST_ROLES = Object.freeze([
  "owner",
  "admin",
  "team_manager",
  "project_manager",
  "team_manager+project_manager",
  "member",
]);
export const HOST_PLANS = Object.freeze([
  "TRIAL",
  "FREE",
  "BASIC",
  "STANDARD",
  "PRO",
  "ENTERPRISE",
]);
export const HOST_THEMES = Object.freeze(["DEFAULT", "DARK"]);
export const servicePath =
  /^\/(?:api\/v1|report\/v1|pto|locations|screenshots)(?:\/|$)/;
const loopbackHost = /^(?:127\.\d+\.\d+\.\d+|localhost|\[::1\])$/;
const jwt = /eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}/g;

/** Replace tokens and the given secrets in text, for anything a host shows or logs. */
export function hideSecrets(text, secrets = []) {
  return secrets
    .filter(Boolean)
    .reduce(
      (value, secret) => value.replaceAll(secret, "[secret]"),
      String(text),
    )
    .replace(jwt, "[token]");
}

function checkSwitches({ role, plan, currency, timeZone }) {
  if (!HOST_ROLES.includes(role))
    throw new TypeError(`Choose a role: ${HOST_ROLES.join(", ")}.`);
  if (!HOST_PLANS.includes(plan))
    throw new TypeError(`Choose a plan: ${HOST_PLANS.join(", ")}.`);
  if (currency !== undefined && !/^[A-Z]{3}$/.test(currency))
    throw new TypeError("Use a three-letter currency code such as EUR.");
  if (timeZone !== undefined) {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone });
    } catch {
      throw new TypeError("Use an IANA time zone such as Europe/Belgrade.");
    }
  }
}

/**
 * The engine shared by Add-on Studio and the headless host: one simulated Clockify workspace
 * from the testkit emulator and one add-on instance, both served from `origin`.
 */
export async function openHostSession({
  load = (name) => import(name),
  addon,
  manifest,
  origin,
  role = "owner",
  plan = "PRO",
  currency,
  timeZone,
  seed,
  scenarios,
  decisions = "model",
  operations = [],
  db,
  codec,
  observe,
  onError,
  jobOptions,
}) {
  checkSwitches({ role, plan, currency, timeZone });
  const [{ emulateAddon }, { canPerform }, { checkRole }] = await Promise.all([
    load("@apet97/clockify115-testkit/addon"),
    load("@apet97/clockify115-sdk/capabilities"),
    load("@apet97/clockify115-sdk"),
  ]);
  let app;
  let claim;
  let emulator;
  async function close() {
    try {
      await app?.shutdown();
    } finally {
      await emulator?.close();
    }
  }
  try {
    emulator = emulateAddon({
      manifest: { ...manifest, baseUrl: origin },
      serviceOrigin: origin,
      role,
      plan,
      ...(currency && { currency }),
      ...(timeZone && { timeZone }),
      ...(seed && { seed }),
      ...(scenarios && { scenarios }),
      // As checkInvariants runs the twin, so the host accepts the calls the invariants accept.
      decisions,
      handler: (request) =>
        claim && new URL(request.url).searchParams.has("auth_token")
          ? claim(request)
          : app.fetchHandler(request),
    });
    app = await addon.instantiate({
      parentOrigin: origin,
      developer: true,
      localEmulatorOrigin: origin,
      publicOrigin: origin,
      publicKey: emulator.publicKeyPem,
      fetch: emulator.fetch,
      db,
      codec,
      observe,
      onError,
      jobOptions,
    });
  } catch (error) {
    await close();
    throw error;
  }
  const caller = role.includes("+") ? { roles: role.split("+") } : { role };
  // The plan check runs first; the role answer comes from the measured role x setting
  // table (clockify-ts-sdk spec/model/roles.json), never from a hand-written role list.
  const capabilities = operations.map((operation) => {
    const { status, evidence, reason, requiredPlan } = canPerform(operation, {
      ...caller,
      plan,
      tokenType: "apiKey",
      settings: emulator.settings,
    });
    if (requiredPlan)
      return { operation, status, evidence, reason: `needs ${requiredPlan}` };
    const measured = checkRole(operation, role, emulator.settings);
    if (measured.decision === "deny") {
      const { status: http, code } = measured.denial ?? {};
      return {
        operation,
        status: "restricted",
        evidence: "observed",
        reason: `measured ${http}${code === undefined ? "" : ` code ${code}`}`,
        source: measured.source,
      };
    }
    if (measured.decision === "unknown")
      return { operation, status, evidence, reason: reason ?? "", warning: measured.warning };
    return {
      operation,
      status: measured.decision === "allow" ? "supported" : status,
      evidence: "observed",
      reason: measured.decision === "varies" ? "depends on the entity" : "",
      source: measured.source,
    };
  });
  const zone = timeZone ?? "UTC";
  const identity = {
    workspaceId: emulator.workspaceId,
    addonId: emulator.addonId,
  };
  return {
    role,
    plan,
    currency: currency ?? "USD",
    timeZone: zone,
    capabilities,
    emulator,
    app,
    identity,
    /** The signed URL Clockify would open for a component path. */
    async signed(path, options) {
      let url;
      claim = (request) => {
        url = request.url;
        return new Response(null, { status: 204 });
      };
      try {
        await emulator.sendComponent(path, {
          timezone: zone,
          ...options,
        });
      } finally {
        claim = undefined;
      }
      if (!url) throw new Error(`The emulator did not open ${path}.`);
      return url;
    },
    /** Route a browser or HTTP request: Clockify services to the emulator, the rest to the add-on. */
    route(request) {
      const { pathname } = new URL(request.url);
      if (servicePath.test(pathname))
        return request.headers.get("x-addon-token")
          ? emulator.fetch(request)
          : Response.json(
              { message: "Send the add-on token in X-Addon-Token." },
              { status: 403 },
            );
      return app.fetchHandler(request);
    },
    close,
  };
}

const second = (ms) =>
  new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(".000Z", "Z");

/**
 * What a workspace user does in Clockify to make it send each webhook event. Each recipe changes
 * the twin through its REST API as that user, so the twin delivers the signed webhook to every
 * subscribed add-on path exactly as for any other write, with the payload it builds from state.
 */
const triggers = {
  NEW_TIME_ENTRY: (api) => api.entry(),
  TIME_ENTRY_UPDATED: async (api) => {
    const entry = await api.entry();
    await api.call("PUT", `/time-entries/${entry.id}`, {
      ...api.interval(),
      description: "Updated by the local host",
      billable: false,
    });
  },
  TIME_ENTRY_DELETED: async (api) =>
    api.call("DELETE", `/time-entries/${(await api.entry()).id}`),
  NEW_TIMER_STARTED: async (api) => {
    await api.call("POST", "/time-entries", { start: second(api.now()) });
    await api.stopTimer();
  },
  TIMER_STOPPED: async (api) => {
    await api.call("POST", "/time-entries", { start: second(api.now()) });
    await api.stopTimer();
  },
  NEW_TAG: (api) => api.named("tags"),
  TAG_UPDATED: async (api) => {
    const tag = await api.named("tags");
    await api.call("PUT", `/tags/${tag.id}`, {
      name: api.name(),
      archived: false,
    });
  },
  TAG_DELETED: async (api) =>
    api.call("DELETE", `/tags/${(await api.named("tags")).id}`),
  NEW_CLIENT: (api) => api.named("clients"),
  CLIENT_UPDATED: async (api) => {
    const client = await api.named("clients");
    await api.call("PUT", `/clients/${client.id}`, { name: api.name() });
  },
  CLIENT_DELETED: async (api) => {
    const client = await api.named("clients");
    // Clockify deletes only an archived client.
    await api.call("PUT", `/clients/${client.id}`, {
      name: client.name,
      archived: true,
    });
    await api.call("DELETE", `/clients/${client.id}`);
  },
  NEW_PROJECT: (api) => api.named("projects", { isPublic: true }),
  PROJECT_UPDATED: async (api) => {
    const project = await api.named("projects", { isPublic: true });
    await api.call("PUT", `/projects/${project.id}`, {
      name: api.name(),
      isPublic: true,
    });
  },
  PROJECT_DELETED: async (api) => {
    const project = await api.named("projects", { isPublic: true });
    // Clockify deletes only an archived project.
    await api.call("PUT", `/projects/${project.id}`, {
      name: project.name,
      isPublic: true,
      archived: true,
    });
    await api.call("DELETE", `/projects/${project.id}`);
  },
  NEW_TASK: async (api) => api.task(),
  TASK_UPDATED: async (api) => {
    const { project, task } = await api.task();
    await api.call("PUT", `/projects/${project.id}/tasks/${task.id}`, {
      name: api.name(),
      status: "DONE",
    });
  },
  TASK_DELETED: async (api) => {
    const { project, task } = await api.task();
    // Clockify deletes only a done task.
    await api.call("PUT", `/projects/${project.id}/tasks/${task.id}`, {
      name: task.name,
      status: "DONE",
    });
    await api.call("DELETE", `/projects/${project.id}/tasks/${task.id}`);
  },
};

/** The webhook events the host can make the twin send by changing its state. */
export const HOST_TRIGGERS = Object.freeze(Object.keys(triggers));

class TriggerRefused extends Error {}

function twinUser(emulator) {
  const prefix = `/workspaces/${emulator.workspaceId}`;
  const api = {
    now: () => emulator.now(),
    name: () => `Local host ${crypto.randomUUID().slice(0, 8)}`,
    interval() {
      const now = emulator.now();
      return { start: second(now - 7_200_000), end: second(now - 3_600_000) };
    },
    /** Call the twin's REST API as the workspace user, not as the add-on. */
    async call(method, path, body) {
      const response = await emulator.fetch(prefix + path, {
        method,
        ...(body !== undefined && {
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      });
      const result = await readBody(response);
      if (!response.ok)
        throw new TriggerRefused(
          `The twin answered ${method} ${path} with ${response.status}${
            result?.message
              ? `: ${String(result.message).replace(/\.$/, "")}`
              : ""
          }.`,
        );
      return result;
    },
    entry: () =>
      api.call("POST", "/time-entries", {
        ...api.interval(),
        description: "Created by the local host",
      }),
    stopTimer: () =>
      api.call("PATCH", `/user/${emulator.userId}/time-entries`, {
        end: second(emulator.now() + 60_000),
      }),
    named: (table, extra = {}) =>
      api.call("POST", `/${table}`, { name: api.name(), ...extra }),
    async task() {
      const project = await api.named("projects", { isPublic: true });
      const task = await api.call("POST", `/projects/${project.id}/tasks`, {
        name: api.name(),
      });
      return { project, task };
    },
  };
  return api;
}

export function toRequest(incoming, origin) {
  const { method } = incoming;
  return new Request(origin + incoming.url, {
    method,
    headers: Object.entries(incoming.headersDistinct).flatMap(
      ([name, values]) => values.map((value) => [name, value]),
    ),
    ...(method !== "GET" &&
      method !== "HEAD" && { body: Readable.toWeb(incoming), duplex: "half" }),
  });
}

export async function respond(outgoing, response) {
  outgoing.writeHead(response.status, Object.fromEntries(response.headers));
  if (response.body) await pipeline(Readable.fromWeb(response.body), outgoing);
  else outgoing.end();
}

/** Allow only loopback destinations through the global fetch until the returned function restores it. */
function blockNetwork(blocked) {
  const original = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    let url;
    try {
      url = new URL(input instanceof Request ? input.url : String(input));
    } catch {
      return original(input, init);
    }
    if (loopbackHost.test(url.hostname)) return original(input, init);
    blocked.push(url.origin);
    return Promise.reject(
      new TypeError(
        `The local Clockify host blocks network access to ${url.origin}.`,
      ),
    );
  };
  return () => {
    globalThis.fetch = original;
  };
}

async function readBody(response) {
  const text = await response.text();
  try {
    return text ? JSON.parse(text) : undefined;
  } catch {
    return text;
  }
}

/**
 * Run an add-on inside a simulated Clockify with fetch kept on loopback: install it, open and use
 * its pages, send webhooks and jobs, take screenshots in headless Chrome and uninstall it.
 * Switch role, plan, currency or time zone with `switch`, which starts a fresh workspace.
 */
export async function startLocalHost(options) {
  const {
    addon,
    load,
    port = 0,
    network = "blocked",
    chrome,
    db,
    codec,
    operations,
    seed,
    scenarios,
    jobOptions,
  } = options;
  if (
    !addon ||
    typeof addon.instantiate !== "function" ||
    typeof addon.compile !== "function"
  )
    throw new TypeError("Pass the add-on that defineAddon returned.");
  let switches = {
    role: options.role ?? "owner",
    plan: options.plan ?? "PRO",
    currency: options.currency,
    timeZone: options.timeZone,
  };
  checkSwitches(switches);
  const events = [];
  const errors = [];
  const blocked = [];
  const restore =
    network === "blocked" ? blockNetwork(blocked) : () => undefined;
  let session;
  const server = createServer((incoming, outgoing) =>
    Promise.resolve()
      .then(() =>
        session
          ? session.route(toRequest(incoming, origin))
          : new Response("The add-on is not running.", { status: 503 }),
      )
      .catch(() => new Response("Internal Server Error", { status: 500 }))
      .then((response) => respond(outgoing, response))
      .catch(() => outgoing.destroy()),
  );
  let origin;
  let browser;
  try {
    await new Promise((done, fail) =>
      server.once("error", fail).listen(port, "127.0.0.1", done),
    );
    origin = `http://127.0.0.1:${server.address().port}`;
  } catch (error) {
    restore();
    throw error;
  }
  const { manifest } = await addon.compile({ publicOrigin: origin });
  async function open() {
    session = await openHostSession({
      load,
      addon,
      manifest,
      origin,
      ...switches,
      seed,
      scenarios,
      operations,
      db,
      codec,
      jobOptions,
      observe: (event) => events.push(event),
      onError: (error, context) =>
        errors.push({ source: context.source, error }),
    });
  }
  try {
    await open();
  } catch (error) {
    server.close();
    restore();
    throw error;
  }
  const secrets = () => [session?.emulator.authToken];
  const host = {
    origin,
    manifest,
    /** Structured events from the add-on: requests, Clockify calls, webhooks, lifecycle, cleanup. */
    events,
    /** Errors the add-on reported, already redacted by the SDK. */
    errors,
    /** Origins that something in this process tried to reach and the host refused. */
    blocked,
    get session() {
      return session;
    },
    get identity() {
      return session.identity;
    },
    get emulator() {
      return session.emulator;
    },
    get app() {
      return session.app;
    },
    async install() {
      const response = await session.emulator.sendLifecycle("INSTALLED");
      return { status: response.status };
    },
    async setStatus(status) {
      const response = await session.emulator.sendLifecycle("STATUS_CHANGED", {
        status,
      });
      return { status: response.status };
    },
    async updateSettings(settings) {
      const response = await session.emulator.sendLifecycle(
        "SETTINGS_UPDATED",
        { settings },
      );
      return { status: response.status };
    },
    /** Uninstall, then count by table the rows of any table that still hold the workspace's ID. A clean uninstall leaves none. */
    async uninstall() {
      const response = await session.emulator.sendLifecycle("DELETED");
      return {
        status: response.status,
        residual: await session.app.residualData(session.identity),
      };
    },
    /** The signed URL that Clockify would frame for a component path. */
    url(path, options) {
      return session.signed(path, options);
    },
    /** Open a component as Clockify would and return its HTML. */
    async page(path, options) {
      const response = await session.emulator.sendComponent(path, {
        timezone: session.timeZone,
        ...options,
      });
      return { status: response.status, html: await response.text() };
    },
    /** Call a view or action as a component's script does, with a fresh viewer token. */
    async call(path, { method = "POST", body, ...options } = {}) {
      const response = await session.emulator.sendFromComponent(path, {
        method,
        ...(method === "POST" && { body }),
        timezone: session.timeZone,
        ...options,
      });
      return { status: response.status, body: await readBody(response) };
    },
    /**
     * Make the twin send a webhook event as Clockify would: change its state as the workspace user,
     * then report each signed delivery to the add-on that the change caused. `status` is
     * `delivered` when every delivery answered 2xx and the add-on reported no error, `failed`
     * otherwise, and `not-triggered` when the twin cannot produce the event for this role and plan.
     */
    async trigger(event) {
      const declared = (manifest.webhooks ?? []).filter(
        (hook) => hook.event === event,
      );
      if (!declared.length)
        throw new TypeError(`The manifest declares no ${event} webhook.`);
      const paths = declared.map((hook) => hook.path);
      const recipe = triggers[event];
      if (!recipe)
        return {
          event,
          paths,
          status: "not-triggered",
          reason: `The local host cannot produce ${event} from twin state. Send a payload with webhook().`,
          deliveries: [],
        };
      const { emulator } = session;
      const seen = new Set(emulator.events.map(({ id }) => id));
      const errorCount = errors.length;
      try {
        await recipe(twinUser(emulator));
      } catch (error) {
        if (!(error instanceof TriggerRefused)) throw error;
        return {
          event,
          paths,
          status: "not-triggered",
          reason: error.message,
          deliveries: [],
        };
      }
      const deliveries = emulator.events
        .filter(({ id }) => !seen.has(id))
        .map(({ eventType, attempts, status }) => ({
          event: eventType,
          status: attempts[0]?.statusCode ?? 0,
          ...(status !== "SUCCEEDED" && { delivery: status }),
        }));
      const own = deliveries.filter((row) => row.event === event);
      const failed =
        errors.length > errorCount ||
        deliveries.some(({ status }) => status < 200 || status >= 300);
      return {
        event,
        paths,
        status: failed ? "failed" : own.length ? "delivered" : "not-triggered",
        ...(!failed &&
          !own.length && {
            reason:
              "The twin changed state but sent no delivery for this event.",
          }),
        deliveries,
      };
    },
    async webhook(event, payload, options) {
      const response = await session.emulator.sendWebhook(
        event,
        { ...payload, workspaceId: session.identity.workspaceId },
        options,
      );
      return { status: response.status, body: await readBody(response) };
    },
    runSchedules(options) {
      return session.app.runSchedules(options);
    },
    /**
     * Open a component in headless Chrome, optionally act on it, and capture a PNG.
     * `act` receives the page: click, fill, text, evaluate and waitFor.
     */
    async screenshot(path, { file, width, height, theme, act, waitFor } = {}) {
      browser ??= await launchBrowser({ executable: chrome });
      const page = await browser.newPage({ width, height });
      try {
        await page.goto(
          await session.signed(path, theme ? { theme } : undefined),
        );
        if (waitFor) await page.waitFor(waitFor);
        const acted = act ? await act(page) : undefined;
        const png = await page.screenshot();
        if (file) await writeFile(file, png);
        const outside = page.requests.filter(
          ({ url }) =>
            !url.startsWith(origin + "/") && !/^(?:data|blob|about):/.test(url),
        );
        return {
          png,
          file,
          text: await page.text(),
          acted,
          requests: page.requests.map(({ method, url }) => ({
            method,
            url: hideSecrets(url.split("?")[0], secrets()),
          })),
          outside: outside.map(({ url }) => new URL(url).origin),
        };
      } finally {
        await page.close();
      }
    },
    /** A summary for agents: switches, installation status, Clockify traffic, metrics and blocked attempts. No secrets. */
    async state() {
      const { app, emulator, identity } = session;
      const installation = await app.stores.installations.getStatus(
        identity.workspaceId,
        identity.addonId,
      );
      return {
        origin,
        ...switches,
        identity,
        installation: installation ?? "not installed",
        capabilities: session.capabilities,
        requests: emulator.requests.map(({ method, path, status, action }) => ({
          method,
          path: hideSecrets(String(path).split("?")[0], secrets()),
          status,
          action,
        })),
        metrics: app.metrics(),
        blocked: [...blocked],
        errors: errors.map(({ source, error }) => ({
          source,
          message: hideSecrets(error?.message ?? String(error), secrets()),
        })),
      };
    },
    /** Start a fresh workspace and add-on instance with other switches. */
    async switch(changes) {
      const next = { ...switches, ...changes };
      checkSwitches(next);
      const previous = session;
      session = undefined;
      await previous?.close();
      switches = next;
      await open();
      return switches;
    },
    async close() {
      try {
        await browser?.close();
        await session?.close();
      } finally {
        session = undefined;
        server.closeAllConnections();
        await new Promise((done) => server.close(() => done()));
        restore();
      }
    },
  };
  return host;
}

const sandboxExec = "/usr/bin/sandbox-exec";
/** Deny every outbound connection except loopback and local sockets, for the host and Chrome. */
const offlineProfile =
  '(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote ip "localhost:*"))(allow network-outbound (remote unix-socket))';
const bootstrap =
  "const [entry, input] = process.argv.slice(1); import(entry).then(({ main }) => main((name) => import(name), input)).catch((error) => { console.error(error); process.exitCode = 1; });";

/**
 * Run a spec project's add-on in the local host in a child process: install it, open and
 * screenshot each page, make the twin send each declared webhook event (or only `triggers`),
 * uninstall it and check that no data or network access remains.
 */
export async function runLocalHost({
  directory = ".",
  screenshots,
  offline = false,
  triggers,
  ...switches
} = {}) {
  const cwd = resolve(directory);
  const entry = new URL("./host-run.mjs", import.meta.url).href;
  const input = JSON.stringify({
    ...switches,
    ...(triggers?.length && { triggers }),
    ...(screenshots && { screenshots: resolve(screenshots) }),
  });
  const args = ["--import", "tsx", "-e", bootstrap, entry, input];
  const sandboxed =
    offline && process.platform === "darwin" && existsSync(sandboxExec);
  if (offline && !sandboxed)
    throw new Error(
      "OS-level offline mode needs macOS sandbox-exec. Without --offline the host still refuses non-loopback fetches and Chrome network access.",
    );
  return new Promise((done, fail) => {
    const child = spawn(
      sandboxed ? sandboxExec : process.execPath,
      sandboxed ? ["-p", offlineProfile, process.execPath, ...args] : args,
      {
        cwd,
        env: {
          ...process.env,
          NO_COLOR: "1",
          ...(sandboxed && { CLOCKIFY_HOST_CHROME_NO_SANDBOX: "1" }),
        },
        stdio: ["ignore", "ignore", "pipe", "ipc"],
      },
    );
    let stderr = "";
    let report;
    child.stderr.on(
      "data",
      (chunk) => (stderr = (stderr + chunk).slice(-8000)),
    );
    child.on("message", (message) => {
      if (message?.type === "report") report = message.report;
    });
    child.on("error", fail);
    child.once("exit", (code) => {
      if (report)
        done({ ...report, isolation: sandboxed ? "os-sandbox" : "process" });
      else
        fail(
          new Error(
            `The local host stopped (${code}).${
              sandboxed && /sandbox_apply/.test(stderr)
                ? " sandbox-exec could not apply the offline profile, which happens when this already runs inside a sandbox. Run without the OS-level sandbox (--no-offline, or offline: false); the host still refuses non-loopback fetches."
                : ""
            }\n${hideSecrets(stderr)}`,
          ),
        );
    });
  });
}
