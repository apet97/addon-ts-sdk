// A benchmark run leaves no process behind: not at a timeout, and not when the runner is interrupted.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { endProcessesIn, processesIn, runCommand } from "./processes.mjs";

const lib = join(import.meta.dirname, "processes.mjs");

// What a grader does: it starts the add-on in a process group of its own, then waits.
const GRADER = `
import { spawn } from "node:child_process";
spawn("sleep 300", { shell: true, detached: true, stdio: "ignore" }).unref();
console.log("started");
setInterval(() => {}, 1000);
`;

function folder(t) {
  const dir = mkdtempSync(join(tmpdir(), "bench-processes-"));
  t.after(() => {
    endProcessesIn(dir);
    rmSync(dir, { recursive: true, force: true });
  });
  writeFileSync(join(dir, "grader.mjs"), GRADER);
  return dir;
}

async function until(check, what, tries = 100) {
  for (; tries > 0; tries -= 1) {
    if (check()) return;
    await new Promise((done) => setTimeout(done, 100));
  }
  assert.fail(what);
}

/** A process that got its signal is still listed for a moment, longer on a busy machine. */
const noneLeft = (dir) =>
  until(
    () => !processesIn(dir).length,
    "a process is left a second after the kill",
    10,
  );

test("a command that times out leaves a child in another process group, and the sweep ends it", async (t) => {
  const dir = folder(t);
  const result = await runCommand(
    `${JSON.stringify(process.execPath)} grader.mjs`,
    { cwd: dir, env: process.env, timeoutMs: 1500 },
  );
  assert.equal(result.timedOut, true);
  assert.equal(
    processesIn(dir).length > 0,
    true,
    "the group kill alone leaves the add-on",
  );
  assert.equal(endProcessesIn(dir) > 0, true);
  await noneLeft(dir);
});

test("the last part of an output without end stays, and the runner lives on", async () => {
  const { stdout, timedOut } = await runCommand("yes planted", {
    cwd: tmpdir(),
    env: process.env,
    timeoutMs: 2000,
  });
  assert.equal(timedOut, true);
  assert.ok(stdout.length <= 20_000_000, `${stdout.length} characters`);
  assert.match(stdout.slice(-100), /planted\nplanted\n/);
});

test(
  "a command has ended although a server that it left still holds its output",
  { timeout: 60_000 },
  async (t) => {
    const dir = folder(t);
    writeFileSync(
      join(dir, "verify.mjs"),
      `import { spawn } from "node:child_process";
spawn("sleep 300", { shell: true, detached: true, stdio: "inherit" }).unref();
console.log("verified");
`,
    );
    const { code, stdout, timedOut } = await runCommand(
      `${JSON.stringify(process.execPath)} verify.mjs`,
      { cwd: dir, env: process.env, timeoutMs: 20_000 },
    );
    assert.deepEqual(
      { code, stdout, timedOut },
      { code: 0, stdout: "verified\n", timedOut: false },
    );
  },
);

test("a folder that does not exist holds no process", () => {
  assert.deepEqual(processesIn(join(tmpdir(), "bench-processes-missing")), []);
  assert.equal(endProcessesIn(join(tmpdir(), "bench-processes-missing")), 0);
});

test("an interrupted runner ends its commands and their children", async (t) => {
  const dir = folder(t);
  writeFileSync(
    join(dir, "runner.mjs"),
    `import { endRunsOnSignal, runCommand } from ${JSON.stringify(lib)};
endRunsOnSignal([${JSON.stringify(dir)}]);
runCommand(${JSON.stringify(`${JSON.stringify(process.execPath)} grader.mjs`)}, { cwd: ${JSON.stringify(dir)}, env: process.env, timeoutMs: 600_000 });
`,
  );
  // The runner's own working directory is outside the folder, as in a real run.
  const runner = spawn(process.execPath, [join(dir, "runner.mjs")], {
    cwd: tmpdir(),
    stdio: "ignore",
  });
  const exited = new Promise((done) => runner.once("exit", done));
  // The grader and the add-on it started.
  await until(
    () => processesIn(dir).length >= 2,
    "the command did not start its child",
  );
  runner.kill("SIGTERM");
  assert.equal(await exited, 143);
  await noneLeft(dir);
});
