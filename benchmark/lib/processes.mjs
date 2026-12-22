// The processes of a benchmark run. An agent or a grader starts its own children (an add-on server, a shell),
// often in their own process groups, so ending the group of the command that was started is not enough.
// Every process of a run has its working directory inside the run's folders; that is how the leftovers are found.
import { spawn, spawnSync } from "node:child_process";
import {
  readdirSync,
  readlinkSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { sep } from "node:path";

const running = new Set();

function endGroup(child) {
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    // The group has ended.
  }
}

/** How much of an output stays, its last part: a command that prints for ever would end the runner with a full string. */
const KEPT_OUTPUT = 10_000_000;

/** Run a shell command in its own process group. At the timeout the whole group is ended. */
export function runCommand(
  command,
  { cwd, env, timeoutMs, stdoutFile, stderrFile },
) {
  return new Promise((done) => {
    const started = Date.now();
    const child = spawn(command, {
      cwd,
      env,
      shell: true,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    running.add(child);
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      if (stdout.length > 2 * KEPT_OUTPUT) stdout = stdout.slice(-KEPT_OUTPUT);
    });
    child.stderr.on(
      "data",
      (chunk) => (stderr = (stderr + chunk).slice(-200_000)),
    );
    const timer = setTimeout(() => {
      timedOut = true;
      endGroup(child);
    }, timeoutMs);
    // A server that the command left in a group of its own can hold the output open, and "close" then never comes.
    child.on("exit", () =>
      setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
      }, 2000).unref(),
    );
    child.on("close", (code) => {
      clearTimeout(timer);
      running.delete(child);
      try {
        if (stdoutFile) writeFileSync(stdoutFile, stdout);
        if (stderrFile) writeFileSync(stderrFile, stderr);
      } catch {
        // The run folder is gone when the benchmark is stopping.
      }
      done({ code, stdout, stderr, timedOut, ms: Date.now() - started });
    });
  });
}

/** The IDs of this user's processes whose working directory is inside one of the folders. */
export function processesIn(...dirs) {
  const roots = dirs.flatMap((dir) => {
    try {
      return [realpathSync(dir)];
    } catch {
      return [];
    }
  });
  if (!roots.length) return [];
  const inside = (cwd) =>
    roots.some((root) => cwd === root || cwd.startsWith(root + sep));
  const found = [];
  if (process.platform === "linux") {
    for (const name of readdirSync("/proc")) {
      if (!/^\d+$/.test(name)) continue;
      try {
        if (inside(readlinkSync(`/proc/${name}/cwd`))) found.push(Number(name));
      } catch {
        // Another user's process, or one that has ended.
      }
    }
  } else {
    const listed = spawnSync(
      "lsof",
      ["-a", "-d", "cwd", "-u", String(process.getuid()), "-Fpn"],
      { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
    );
    let pid;
    for (const line of (listed.stdout ?? "").split("\n")) {
      if (line.startsWith("p")) pid = Number(line.slice(1));
      else if (line.startsWith("n") && inside(line.slice(1))) found.push(pid);
    }
  }
  return found.filter((pid) => pid !== process.pid);
}

/** End every process whose working directory is inside one of the folders. Returns how many it ended. */
export function endProcessesIn(...dirs) {
  let ended = 0;
  // A process that is ended while it starts a child can leave that child, so look again until none is left.
  for (let round = 0; round < 5; round += 1) {
    const found = processesIn(...dirs);
    if (!found.length) break;
    for (const pid of found) {
      try {
        process.kill(pid, "SIGKILL");
        ended += 1;
      } catch {
        // It ended by itself.
      }
    }
  }
  return ended;
}

/** When the runner is interrupted, end the commands it started and everything inside the folders, then exit. */
export function endRunsOnSignal(dirs, cleanUp = () => {}) {
  for (const [signal, code] of [
    ["SIGINT", 130],
    ["SIGTERM", 143],
    ["SIGHUP", 129],
  ])
    process.once(signal, () => {
      for (const child of running) endGroup(child);
      endProcessesIn(...dirs);
      cleanUp();
      process.exit(code);
    });
}
