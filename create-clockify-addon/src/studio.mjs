import { spawn } from "node:child_process";
import { watch } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { blocked, checkAddonReadiness, excerpt } from "./ready.mjs";

const defaultPort = 4747;
const settleMs = 300;
const startTimeoutMs = 60_000;
const stopTimeoutMs = 10_000;
const projectFiles = new Set([
  "addon.spec.json",
  "manifest.json",
  "package.json",
  "wrangler.toml",
  ".gitignore",
]);
const bootstrap =
  "const [entry, port] = process.argv.slice(1); import(entry).then(({ main }) => main((name) => import(name), port));";

function stop(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null)
    return Promise.resolve();
  return new Promise((done) => {
    const timer = setTimeout(() => child.kill("SIGKILL"), stopTimeoutMs);
    child.once("exit", () => {
      clearTimeout(timer);
      done();
    });
    child.kill("SIGTERM");
  });
}

/** Serve a spec project's add-on, its pages and the Clockify emulator on one loopback origin. Restart them and rerun the readiness checks after each change. */
export async function startAddonStudio(options = {}) {
  const directory = resolve(options.directory ?? ".");
  const onEvent = options.onEvent ?? (() => undefined);
  const pkg = JSON.parse(
    await readFile(join(directory, "package.json"), "utf8"),
  );
  if (!pkg.clockifyAddon)
    throw new Error(
      "Run the Studio in a project made by create-clockify-addon --spec.",
    );
  const reason = await blocked(directory, pkg.clockifyAddon.store);
  if (reason) throw new Error(reason);
  let port = options.port ?? defaultPort;
  let child;
  let checking;
  let checked = Promise.resolve();
  let timer;
  let changes = 0;
  let closed = false;
  let restarts = Promise.resolve();
  const retired = new WeakSet();

  async function verify(current) {
    checking?.abort();
    const run = (checking = new AbortController());
    const previous = checked;
    checked = (async () => {
      await previous;
      if (run.signal.aborted) return;
      return checkAddonReadiness({
        directory,
        audit: false,
        // They take from seconds to a minute, too long after each saved file.
        invariants: false,
        // The Studio checks after each save. The planted bugs take too long for that.
        planted: false,
        signal: run.signal,
      }).catch((error) => ({
        ready: false,
        checks: [{ id: "readiness", status: "fail", message: error.message }],
      }));
    })();
    const report = await checked;
    if (run.signal.aborted || current !== child || !current.connected) return;
    current.send({ type: "readiness", report });
    onEvent({ type: "readiness", report });
  }

  function launch() {
    return new Promise((done, fail) => {
      const entry = new URL("./studio-server.mjs", import.meta.url).href;
      const current = spawn(
        process.execPath,
        ["--import", "tsx", "-e", bootstrap, entry, String(port)],
        {
          cwd: directory,
          env: { ...process.env, NO_COLOR: "1" },
          stdio: ["ignore", "ignore", "pipe", "ipc"],
        },
      );
      let stderr = "";
      let serving = false;
      let stalled = false;
      const starting = setTimeout(() => {
        stalled = true;
        stop(current);
      }, startTimeoutMs);
      child = current;
      current.stderr.on("data", (chunk) => (stderr += chunk));
      current.on("message", (message) => {
        if (message?.type === "verify") verify(current);
        if (message?.type !== "listening") return;
        clearTimeout(starting);
        serving = true;
        port = message.port;
        if (message.failure)
          onEvent({ type: "failed", message: message.failure });
        done(message.origin);
        verify(current);
      });
      const ended = async (status) => {
        clearTimeout(starting);
        const detail = (await excerpt(stderr, directory)).join("\n");
        if (retired.has(current)) done(undefined);
        else if (!serving)
          fail(
            new Error(
              `The Studio stopped before it served (${stalled ? `no answer in ${startTimeoutMs / 1000} seconds` : status}).\n${detail}`,
            ),
          );
        else onEvent({ type: "stopped", message: `${status}\n${detail}` });
      };
      current.on("error", (error) => {
        if (current.pid === undefined) ended(error.message);
      });
      current.once("exit", (code, signal) => ended(code ?? signal));
    });
  }

  function retire(current) {
    if (current) retired.add(current);
    return stop(current);
  }

  async function restart(file, change) {
    if (closed || change !== changes) return;
    onEvent({ type: "restarting", file });
    await retire(child);
    if (closed || change !== changes) return;
    await launch().catch((error) =>
      onEvent({ type: "failed", message: error.message }),
    );
  }

  function changed(file) {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const change = ++changes;
      checking?.abort();
      retire(child);
      restarts = restarts.then(() => restart(file, change));
    }, settleMs);
  }

  const origin = await launch();
  let watchers;
  try {
    watchers = [
      watch(join(directory, "src"), { recursive: true }, (_, name) =>
        changed(join("src", String(name))),
      ),
      watch(directory, (_, name) => {
        if (projectFiles.has(String(name))) changed(String(name));
      }),
    ];
  } catch (error) {
    await retire(child);
    throw error;
  }
  for (const watcher of watchers)
    watcher.on("error", (error) =>
      onEvent({ type: "unwatched", message: error.message }),
    );
  return {
    url: origin + "/__studio",
    async close() {
      closed = true;
      clearTimeout(timer);
      for (const watcher of watchers) watcher.close();
      checking?.abort();
      await retire(child);
      await restarts;
      await checked;
    },
  };
}
