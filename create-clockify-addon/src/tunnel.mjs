import { spawn, execFile } from "node:child_process";
import { createServer } from "node:http";
import { existsSync } from "node:fs";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseEnv, promisify } from "node:util";
import { hideSecrets, respond, toRequest } from "./host.mjs";

const run = promisify(execFile);
const developerOrigin = "https://developer.clockify.me";
const hostnamePattern =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const keyBytes = 32;

async function cloudflaredTunnel(name, env) {
  let stdout;
  try {
    ({ stdout } = await run("cloudflared", ["tunnel", "list", "-o", "json"], {
      env,
      maxBuffer: 8 * 1024 * 1024,
    }));
  } catch (error) {
    throw new Error(
      error.code === "ENOENT"
        ? "Install cloudflared and run cloudflared tunnel login first."
        : `cloudflared tunnel list failed: ${hideSecrets(error.stderr || error.message)}`,
      { cause: error },
    );
  }
  // cloudflared prints null for an account without tunnels.
  const rows = (JSON.parse(stdout) ?? []).filter((row) => row.name === name);
  if (rows.length !== 1)
    throw new Error(
      `No single named tunnel ${name}. Create it with cloudflared tunnel create ${name} and route its hostname with cloudflared tunnel route dns ${name} <hostname>.`,
    );
  const [{ id, connections = [] }] = rows;
  if (connections.length)
    throw new Error(
      `The tunnel ${name} already has an active connector. Stop it first: two connectors would split the traffic.`,
    );
  const credentials = join(homedir(), ".cloudflared", `${id}.json`);
  if (!existsSync(credentials))
    throw new Error(
      `The credentials file for tunnel ${name} is missing: ${credentials}.`,
    );
  return { id, credentials };
}

/** Ask until `check` holds. It ends at once with the reason of `signal`. */
async function waitFor(check, { timeoutMs, everyMs = 1000, what, signal }) {
  const until = Date.now() + timeoutMs;
  let last;
  while (Date.now() < until) {
    let ready = false;
    try {
      ready = await check();
    } catch (error) {
      last = error;
    }
    signal.throwIfAborted();
    if (ready) return;
    await delay(everyMs, undefined, { signal }).catch(() => undefined);
    signal.throwIfAborted();
  }
  throw new Error(
    `${what} did not come up in ${timeoutMs / 1000} s.${last ? ` ${last.message}` : ""}`,
  );
}

/** Refuse a port that another process has. Its answers would pass for those of the add-on that this call starts. */
async function requireFreePort(port) {
  const server = createServer();
  await new Promise((done, fail) =>
    server.once("error", fail).listen(port, "127.0.0.1", done),
  ).catch((error) => {
    throw new Error(
      error.code === "EADDRINUSE"
        ? `Port ${port}, on which the add-on listens, is in use, for example by the add-on of an earlier --tunnel. Stop that process, or choose another --port: the add-on takes the one after it.`
        : error.message,
      { cause: error },
    );
  });
  await new Promise((done) => server.close(done));
}

async function manifestKey(url, signal) {
  const response = await fetch(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
    cache: "no-store",
  });
  if (!response.ok) return undefined;
  const manifest = await response.json().catch(() => undefined);
  return manifest?.key;
}

/** What one request through the tunnel was, without tokens or bodies. */
function describe(request, response) {
  const { pathname } = new URL(request.url);
  const headers = request.headers;
  const kind = headers.get("x-addon-lifecycle-token")
    ? "lifecycle"
    : headers.get("clockify-signature")
      ? "webhook"
      : pathname === "/manifest"
        ? "manifest"
        : "request";
  const event = headers.get("clockify-webhook-event-type");
  return {
    at: new Date().toISOString(),
    kind,
    method: request.method,
    path: pathname,
    ...(event && { event }),
    status: response.status,
    // The add-on SDK verifies every signed call it routes: 2xx when it verified, 401 or 403 when not.
    // Any other status (such as 404 for a path this add-on does not serve) says nothing either way.
    ...((kind === "lifecycle" || kind === "webhook") &&
      (response.ok || response.status === 401 || response.status === 403) && {
        verified: response.ok,
      }),
  };
}

/**
 * Serve a spec project's add-on on this machine at a stable public hostname through a named
 * Cloudflare Tunnel, so the add-on can be installed by link in a Clockify developer workspace and
 * receive its real lifecycle calls and webhooks. The add-on runs in developer mode with
 * `PUBLIC_BASE_URL` set to the hostname. A SQLite store and the token key default to a private
 * folder under ~/.clockify-addon-tunnel/<key>, so an installation survives restarts.
 *
 * `serveAddon` starts the add-on in this process instead, with the environment that its own process would get.
 * `signal` stops everything, also while it starts.
 */
export async function startAddonTunnel({
  directory = ".",
  hostname,
  tunnel = hostname?.split(".")[0],
  port = 8788,
  timeoutMs = 90_000,
  onRequest = () => undefined,
  serveAddon,
  signal,
  env: outer = process.env,
} = {}) {
  if (!hostname || !hostnamePattern.test(hostname))
    throw new TypeError(
      "Give the tunnel's public hostname, such as addons.example.com.",
    );
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new TypeError("Use a --port from 1 to 65535.");
  const cwd = resolve(directory);
  const project = JSON.parse(await readFile(join(cwd, "package.json"), "utf8"));
  const target = project.clockifyAddon;
  if (!target)
    throw new Error(
      "Run --tunnel in a spec project made by create-clockify-addon.",
    );
  if (target.runtime === "worker" && !serveAddon)
    throw new Error(
      "This add-on runs on Cloudflare Workers, and --tunnel serves only an add-on for Node. Put it on its own hostname with --deploy.",
    );
  const spec = JSON.parse(await readFile(join(cwd, "addon.spec.json"), "utf8"));
  const key = spec.key;
  const fromFile = existsSync(join(cwd, ".env"))
    ? parseEnv(await readFile(join(cwd, ".env"), "utf8"))
    : {};
  const given = (name) => outer[name] ?? fromFile[name];
  const cloudflaredEnv = {
    ...outer,
    GODEBUG: outer.GODEBUG ?? "netdns=go",
    TUNNEL_TRANSPORT_PROTOCOL: outer.TUNNEL_TRANSPORT_PROTOCOL ?? "http2",
  };
  const local = port + 1;
  if (!serveAddon) await requireFreePort(local);
  const { id, credentials } = await cloudflaredTunnel(tunnel, cloudflaredEnv);

  const data = join(homedir(), ".clockify-addon-tunnel", key);
  await mkdir(data, { recursive: true, mode: 0o700 });
  await chmod(data, 0o700);
  const defaults = {};
  if (!given("ADDON_KEY")) {
    const file = join(data, "addon-key");
    if (!existsSync(file))
      await writeFile(
        file,
        Buffer.from(crypto.getRandomValues(new Uint8Array(keyBytes))).toString(
          "base64",
        ),
        { mode: 0o600, flag: "wx" },
      );
    defaults.ADDON_KEY = (await readFile(file, "utf8")).trim();
  }
  if (target.store === "sqlite" && !given("DATABASE_PATH"))
    defaults.DATABASE_PATH = join(data, "addon.sqlite");
  if (target.store === "postgres" && !given("DATABASE_URL"))
    throw new Error(
      "Set DATABASE_URL in the environment or .env for a PostgreSQL add-on.",
    );

  const publicUrl = `https://${hostname}`;
  const scratch = await mkdtemp(join(tmpdir(), "clockify-tunnel-"));
  const children = [];
  const ended = Promise.withResolvers();
  // Aborts with the reason why the start cannot succeed any more.
  const halted = new AbortController();
  const starting = AbortSignal.any(
    signal ? [halted.signal, signal] : [halted.signal],
  );
  let served;
  let proxy;
  let closing;
  /** Start a process, and hear of its end from the first moment on. */
  function start(name, command, args, options) {
    const child = spawn(command, args, options);
    const gone = new Promise((done) => {
      const end = (code, by) => {
        ended.resolve({ child: name, code, signal: by });
        halted.abort(new Error(`The ${name} stopped (${code ?? by}).`));
        done();
      };
      child.once("exit", end);
      child.on("error", ({ code }) => end(null, code));
    });
    children.push({ child, gone });
  }
  async function close() {
    closing ??= (async () => {
      await Promise.all(
        children.map(async ({ child, gone }) => {
          child.kill("SIGTERM");
          const timer = setTimeout(() => child.kill("SIGKILL"), 5000);
          await gone;
          clearTimeout(timer);
        }),
      );
      if (proxy) {
        proxy.closeAllConnections();
        await new Promise((done) => proxy.close(() => done()));
      }
      await served?.close();
      await rm(scratch, { recursive: true, force: true });
    })();
    return closing;
  }
  try {
    starting.throwIfAborted();
    const env = {
      ...outer,
      ...defaults,
      PORT: String(local),
      PUBLIC_BASE_URL: publicUrl,
      DEVELOPER_MODE: "true",
      CLOCKIFY_PARENT_ORIGIN: developerOrigin,
    };
    const upstream = `http://127.0.0.1:${local}`;
    served = await serveAddon?.(env);
    // Without serveAddon: the add-on itself, as npm start runs it, on a loopback port behind the logging proxy.
    if (!served)
      start(
        "add-on",
        process.execPath,
        ["--env-file-if-exists=.env", "--import", "tsx", "src/index.ts"],
        { cwd, env, stdio: ["ignore", "inherit", "inherit"] },
      );
    const answer = served
      ? served.handle
      : (request) => fetch(request, { redirect: "manual" });
    proxy = createServer((incoming, outgoing) =>
      Promise.resolve()
        .then(async () => {
          const request = toRequest(incoming, served ? publicUrl : upstream);
          const response = await answer(request).catch(
            () => new Response("The add-on is not answering.", { status: 502 }),
          );
          onRequest(describe(request, response));
          return response;
        })
        .then((response) => respond(outgoing, response))
        .catch(() => outgoing.destroy()),
    );
    await new Promise((done, fail) =>
      proxy.once("error", fail).listen(port, "127.0.0.1", done),
    );
    if (!served)
      await waitFor(
        async () =>
          (await manifestKey(`${upstream}/manifest`, starting)) === key,
        { timeoutMs, what: "The add-on", signal: starting },
      );

    const config = join(scratch, "tunnel.yml");
    await writeFile(
      config,
      [
        `tunnel: ${id}`,
        `credentials-file: ${credentials}`,
        "ingress:",
        `  - hostname: ${hostname}`,
        `    service: http://127.0.0.1:${port}`,
        "  - service: http_status:404",
        "",
      ].join("\n"),
      { mode: 0o600 },
    );
    // Connector output can name the tunnel's credentials; keep it out of the terminal.
    starting.throwIfAborted();
    start(
      "cloudflared",
      "cloudflared",
      ["tunnel", "--no-autoupdate", "--config", config, "run", id],
      { env: cloudflaredEnv, stdio: "ignore" },
    );
    await waitFor(
      async () =>
        (await manifestKey(
          `${publicUrl}/manifest?probe=${Date.now()}`,
          starting,
        )) === key,
      {
        timeoutMs,
        everyMs: 3000,
        what: `The public route ${publicUrl}`,
        signal: starting,
      },
    );
    signal?.addEventListener("abort", () => void close(), { once: true });
    return {
      key,
      url: publicUrl,
      manifestUrl: `${publicUrl}/manifest`,
      tunnel,
      /** Settles when the add-on or the connector stops, by itself or through close. */
      stopped: ended.promise,
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
