import { spawn } from "node:child_process";
import { watch } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { blocked, checkAddonReadiness } from "./ready.mjs";

const defaultPort = 4747;
const settleMs = 300;
const stopTimeoutMs = 10_000;
const shownLines = 4;
const projectFiles = new Set([
  "addon.spec.json",
  "manifest.json",
  "package.json",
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
  let checks = 0;
  let timer;
  let closed = false;
  let restarts = Promise.resolve();
  const retired = new WeakSet();

  async function verify(current) {
    const run = ++checks;
    const report = await checkAddonReadiness({ directory, audit: false }).catch(
      (error) => ({
        ready: false,
        checks: [{ id: "readiness", status: "fail", message: error.message }],
      }),
    );
    if (run !== checks || current !== child || !current.connected) return;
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
      child = current;
      current.stderr.on("data", (chunk) => (stderr += chunk));
      current.on("message", (message) => {
        if (message?.type === "verify") verify(current);
        if (message?.type !== "listening") return;
        serving = true;
        port = Number(new URL(message.origin).port);
        if (message.failure)
          onEvent({ type: "failed", message: message.failure });
        done(message.origin);
        verify(current);
      });
      current.once("exit", (code, signal) => {
        const detail = stderr
          .trim()
          .split("\n")
          .slice(0, shownLines)
          .join("\n");
        if (!serving)
          fail(
            new Error(
              `The Studio stopped before it served (${code ?? signal}).\n${detail}`,
            ),
          );
        else if (!retired.has(current))
          onEvent({ type: "stopped", message: `${code ?? signal}\n${detail}` });
      });
    });
  }

  function retire(current) {
    if (current) retired.add(current);
    return stop(current);
  }

  async function restart(file) {
    if (closed) return;
    onEvent({ type: "restarting", file });
    await retire(child);
    await launch().catch((error) =>
      onEvent({ type: "failed", message: error.message }),
    );
  }

  function changed(file) {
    clearTimeout(timer);
    timer = setTimeout(() => {
      restarts = restarts.then(() => restart(file));
    }, settleMs);
  }

  const origin = await launch();
  const watchers = [
    watch(join(directory, "src"), { recursive: true }, (_, name) =>
      changed(join("src", String(name))),
    ),
    watch(directory, (_, name) => {
      if (projectFiles.has(String(name))) changed(String(name));
    }),
  ];
  return {
    url: origin + "/__studio",
    async close() {
      closed = true;
      clearTimeout(timer);
      for (const watcher of watchers) watcher.close();
      await restarts;
      await retire(child);
    },
  };
}
