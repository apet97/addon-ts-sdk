import { spawn } from "node:child_process";
import { rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { refuse } from "./schema.mjs";

/** Where a module of a package is, seen from the project, the creator or the current folder. */
export function locate(name, directory) {
  for (const base of [
    resolve(directory, "package.json"),
    import.meta.url,
    resolve("package.json"),
  ]) {
    const load = createRequire(base);
    try {
      return { load, file: load.resolve(name) };
    } catch (error) {
      if (
        !["MODULE_NOT_FOUND", "ERR_PACKAGE_PATH_NOT_EXPORTED"].includes(
          error.code,
        )
      )
        throw error;
    }
  }
}

/** A package that `locate` finds, or undefined. */
export function load(name, directory) {
  const found = locate(name, directory);
  return found?.load(found.file);
}

/** TypeScript, or undefined before npm install. Version 7 has no API in its package, which the checks need. */
export function loadTypeScript(directory) {
  const ts = load("typescript", directory);
  if (ts && !ts.createProgram)
    refuse(
      "E_SPEC_PEER",
      "typescript",
      `This project has TypeScript ${ts.version}. The checks need TypeScript 6. Run npm install -D typescript@^6.0.3.`,
    );
  return ts;
}

/**
 * The environment for a command that checks a project. `node --test` marks its own processes with NODE_TEST_CONTEXT,
 * and a `node --test` that inherits the mark skips every file and exits with 0.
 */
const checkEnvironment = (extra) => ({
  ...process.env,
  NODE_TEST_CONTEXT: undefined,
  NO_COLOR: "1",
  ...extra,
});

/** How long a child has to clean up, such as its schema in PostgreSQL. One that is stuck in a loop reads no signal. */
const graceMs = 5_000;
/** The children of `run` that still work, each with the function that ends it after the grace time. */
const children = new Map();
let ending;

/** A signal that ends this process ends the children first: nobody would stop one that is stuck. */
function endChildren(signal) {
  ending = signal;
  for (const [child, endSoon] of children) {
    // The terminal gives the other signals to the children too, and a second one would end their cleaning.
    if (signal === "SIGTERM") child.kill(signal);
    endSoon();
  }
}

function watch(child, endSoon) {
  if (!children.size)
    for (const signal of stopSignals) process.on(signal, endChildren);
  children.set(child, endSoon);
}

function unwatch(child) {
  if (!children.delete(child) || children.size) return;
  for (const signal of stopSignals) process.off(signal, endChildren);
  if (ending && !process.listenerCount(ending))
    process.kill(process.pid, ending);
}

/**
 * Run a command in a project. A child that has not ended some seconds after `timeout`, after `signal` or after a signal
 * to this process is killed. `status` says in words how it ended, `code` is -1 when it did not start, and `output` has
 * stdout and stderr in the order in which they came. `onStopped` runs before anything else when a signal ended the child.
 * It must not wait for a promise, because the same signal can end this process.
 */
export function run(
  command,
  args,
  cwd,
  { env, timeout, signal, onStopped } = {},
) {
  return new Promise((done) => {
    const started = Date.now();
    const child = spawn(command, args, {
      cwd,
      timeout,
      signal,
      env: checkEnvironment(env),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let last;
    const endSoon = () => {
      last ??= setTimeout(() => child.kill("SIGKILL"), graceMs);
    };
    const limit = timeout && setTimeout(endSoon, timeout);
    signal?.addEventListener("abort", endSoon, { once: true });
    const ended = () => {
      clearTimeout(limit);
      clearTimeout(last);
      signal?.removeEventListener("abort", endSoon);
      unwatch(child);
    };
    if (child.pid !== undefined) watch(child, endSoon);
    const text = { stdout: "", stderr: "", output: "" };
    for (const name of ["stdout", "stderr"])
      child[name].on("data", (chunk) => {
        text[name] += chunk;
        text.output += chunk;
      });
    child.on("error", ({ message }) => {
      if (child.pid !== undefined) return;
      ended();
      done({
        code: -1,
        status: "did not start",
        stdout: "",
        stderr: message,
        output: message,
      });
    });
    child.on("close", (code, stopped) => {
      if (stopped !== null) onStopped?.();
      ended();
      done({
        code,
        status:
          stopped === null
            ? `exited with code ${code}`
            : Date.now() - started >= timeout
              ? `ran longer than ${timeout / 1000} seconds`
              : `was stopped by ${stopped}`,
        ...text,
      });
    });
  });
}

/**
 * Delete a folder in which processes of a project worked. One of them can still write a last file, and then the folder
 * is not empty when its turn comes, so Node tries again for one and a half seconds.
 */
export const removeFolder = (folder) =>
  rm(folder, { recursive: true, force: true, maxRetries: 5 });

/** Signals after which a local process of an add-on, or a check, cleans up before it ends. */
export const stopSignals = ["SIGINT", "SIGTERM", "SIGHUP"];

/**
 * Call `clean` when a signal ends this process, because no finally block runs then. It returns the function that ends
 * the watch.
 */
export function onStop(clean) {
  const stopped = (signal) => {
    clean();
    if (!process.listenerCount(signal)) process.kill(process.pid, signal);
  };
  for (const signal of stopSignals) process.once(signal, stopped);
  return () => {
    for (const signal of stopSignals) process.off(signal, stopped);
  };
}
