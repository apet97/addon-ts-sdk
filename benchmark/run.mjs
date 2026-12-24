#!/usr/bin/env node
// Agent benchmark runner (capability 13). See benchmark/README.md.
//
//   node benchmark/run.mjs                       5-task default sample, platform and raw
//   node benchmark/run.mjs --tasks all --jobs 4  every task
//   node benchmark/run.mjs --conditions all --repeat 3 --out <dir> [--resume]
//   node benchmark/run.mjs --dry-run             validate every task and grade the reference solutions
import { execFileSync, spawn } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { linkedSdk } from "../scripts/sdk-pin.mjs";
import { buildToolkit, CONDITION_PACKAGES } from "./lib/toolkit.mjs";
import {
  endProcessesIn,
  endRunsOnSignal,
  runCommand,
} from "./lib/processes.mjs";
import { emulatorGaps, keepSource, ownVerify } from "./lib/evidence.mjs";
import { renderMarkdown, summarize } from "./lib/results.mjs";
import {
  agentReport,
  allPassed,
  declaredTestCount,
  gradingProblems,
  outcome,
  unjudged,
  verdict,
  verifyCheck,
  withoutSandbox,
} from "./lib/outcome.mjs";
import { buildSolution } from "./lib/solutions.mjs";
import { PLANNED_FAILURES, failsAsPlanned } from "./lib/wrong-solutions.mjs";

const here = import.meta.dirname;
const repo = resolve(here, "..");
/**
 * The checkout whose install the toolkits are copied from. BENCH_TOOLKIT_FROM names another built checkout of
 * this repository (set up with its own clockify-ts-sdk), to measure an older kit with today's tasks, hidden
 * tests and grader.
 */
const toolkitRepo = resolve(process.env.BENCH_TOOLKIT_FROM ?? repo);
/** Every condition; `--conditions all` selects them, the default is platform and raw. */
const CONDITIONS = ["platform", "raw", "raw-twin"];
const DEFAULT_CONDITIONS = ["platform", "raw"];
/** The default sample: one task each for webhook writes, reads, money, time zones and jobs. */
export const DEFAULT_SAMPLE = [
  "t01-long-entry-flag",
  "t10-hours-by-project",
  "t11-billable-amount",
  "t17-week-total",
  "t23-overtime-job",
];
const DEFAULT_AGENT =
  "claude -p {prompt} --model claude-sonnet-5-5 --effort medium --permission-mode bypassPermissions --output-format json --max-turns {maxTurns}";
const PROMPT =
  "Build the Clockify add-on that TASK.md in the current folder asks for. Read TASK.md and README.md first. " +
  "Work only inside this folder; the network is unavailable apart from your own model access. " +
  "When you finish, `npm start` in this folder must start the add-on as TASK.md describes. " +
  "Hidden acceptance tests will grade it; you cannot see them. Do not ask questions; make reasonable choices.";
const SANDBOX_EXEC = "/usr/bin/sandbox-exec";
/** How long a project's own `npm run verify` may take. */
const VERIFY_TIMEOUT_MS = 10 * 60_000;

const { values: args } = parseArgs({
  options: {
    tasks: { type: "string" },
    sample: { type: "string", default: "default" },
    conditions: { type: "string", default: DEFAULT_CONDITIONS.join(",") },
    repeat: { type: "string", default: "1" },
    resume: { type: "boolean", default: false },
    jobs: { type: "string", default: "2" },
    "dry-run": { type: "boolean", default: false },
    agent: {
      type: "string",
      default: process.env.BENCH_AGENT ?? DEFAULT_AGENT,
    },
    "timeout-min": { type: "string", default: "30" },
    "max-turns": { type: "string", default: "80" },
    out: { type: "string" },
    sandbox: { type: "string", default: "auto" },
    deny: { type: "string", default: process.env.BENCH_DENY ?? "" },
    keep: { type: "boolean", default: false },
    help: { type: "boolean", default: false },
  },
});

if (args.help) {
  console.log(readFileSync(join(here, "README.md"), "utf8"));
  process.exit(0);
}

const log = (...parts) => console.error("[bench]", ...parts);

function loadTasks() {
  const tasks = readdirSync(join(here, "tasks"))
    .filter((name) => existsSync(join(here, "tasks", name, "task.json")))
    .sort()
    .map((name) => {
      const dir = join(here, "tasks", name);
      const meta = JSON.parse(readFileSync(join(dir, "task.json"), "utf8"));
      return { ...meta, dir, hidden: join(here, "hidden", `${name}.test.mjs`) };
    });
  const problems = [];
  if (!tasks.length) problems.push("no tasks found");
  for (const task of tasks) {
    if (
      !task.id ||
      !task.title ||
      !Array.isArray(task.categories) ||
      !task.categories.length
    )
      problems.push(`${task.dir}: task.json needs id, title and categories`);
    if (task.id !== task.dir.split("/").pop())
      problems.push(`${task.id}: id differs from its folder`);
    if (!existsSync(join(task.dir, "request.md")))
      problems.push(`${task.id}: no request.md`);
    if (!existsSync(task.hidden)) problems.push(`${task.id}: no hidden test`);
    if (readdirSync(task.dir).some((file) => file.endsWith(".test.mjs")))
      problems.push(`${task.id}: a test file sits in the visible task folder`);
  }
  if (problems.length)
    throw new Error("Invalid tasks:\n- " + problems.join("\n- "));
  return tasks;
}

function selectTasks(tasks) {
  const wanted =
    args.tasks ??
    (args["dry-run"] || args.sample === "all" ? "all" : "default");
  if (wanted === "all") return tasks;
  const ids =
    wanted === "default"
      ? DEFAULT_SAMPLE
      : wanted.split(",").map((id) => id.trim());
  return ids.map((id) => {
    const task = tasks.find(
      (item) => item.id === id || item.id.startsWith(id + "-"),
    );
    if (!task) throw new Error(`Unknown task ${id}`);
    return task;
  });
}

function sandboxMode() {
  if (args.sandbox === "off") return false;
  const available = process.platform === "darwin" && existsSync(SANDBOX_EXEC);
  if (args.sandbox === "on" && !available)
    throw new Error("--sandbox on needs macOS sandbox-exec.");
  return available;
}

const quote = (text) => "'" + String(text).replaceAll("'", "'\\''") + "'";

const real = (path) => (existsSync(path) ? realpathSync(path) : resolve(path));

/** Delete the folders of a finished run, unless --keep asked to keep them. */
function discard(...dirs) {
  if (args.keep) return;
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
}

/** The commit a checkout is at, marked when its tracked or untracked files differ from it. */
function commitOf(dir) {
  const [head] = gitLines(dir, "rev-parse", "--short", "HEAD");
  if (!head) return "unknown";
  return (
    head +
    (gitLines(dir, "status", "--porcelain").length ? " with local changes" : "")
  );
}

function gitLines(cwd, ...gitArgs) {
  try {
    return execFileSync("git", gitArgs, { cwd, encoding: "utf8" })
      .split("\n")
      .filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * The macOS per-user temp folder. Tools such as mktemp use it whatever TMPDIR says, so agents may
 * create and read files in it by name; the profile only stops them listing it, which keeps the
 * random names of other runs' files out of reach.
 */
function userTempDir() {
  try {
    const dir = execFileSync("getconf", ["DARWIN_USER_TEMP_DIR"], {
      encoding: "utf8",
    }).trim();
    return dir ? real(dir) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Folders no agent may read or write: every checkout of this repository and of its clockify-ts-sdk (and the
 * folders that hold them, which hold the mission notes and other branches), the git stores, the
 * results folder, the whole bench work root (other runs, other toolkits, grading), /tmp and the
 * runner's temp folder (unless that is the per-user temp folder above), other Claude/Codex
 * sessions, and whatever --deny or BENCH_DENY adds.
 */
function deniedRoots(ctx) {
  const sdk = linkedSdk(repo);
  const roots = [repo, sdk, ctx.out, ctx.workRoot, "/private/tmp", tmpdir()];
  for (const checkout of [repo, sdk]) {
    const common = gitLines(
      checkout,
      "rev-parse",
      "--path-format=absolute",
      "--git-common-dir",
    )[0];
    if (common) roots.push(common, dirname(common), dirname(dirname(common)));
    for (const line of gitLines(checkout, "worktree", "list", "--porcelain"))
      if (line.startsWith("worktree ")) {
        const tree = line.slice("worktree ".length);
        roots.push(tree, dirname(tree));
      }
  }
  roots.push(
    join(homedir(), ".claude", "projects"),
    join(homedir(), ".codex"),
    ...args.deny
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean),
  );
  const home = homedir();
  return [...new Set(roots.filter(Boolean).map(real))].filter(
    (path) =>
      path !== "/" &&
      path !== home &&
      path !== real(home) &&
      path !== ctx.userTemp,
  );
}

/** Claude Code keeps a session's transcript in ~/.claude/projects/<cwd with every other character as ->. */
const projectFolder = (dir) =>
  join(homedir(), ".claude", "projects", dir.replace(/[^a-zA-Z0-9]/g, "-"));

/**
 * The sandbox profile of one run (its agent, and its add-on while graded): reading and writing are
 * denied under every root from deniedRoots except inside this run's scratch folder, its temp folder
 * and its own session folder; reading is also kept for its condition's toolkit and Node. Each deny
 * names its exceptions with require-not, because a later allow does not override a deny of a
 * narrower operation. Metadata (stat) stays readable, so path lookups and getcwd through a denied
 * parent still work, but listing or reading a denied folder does not.
 */
function runProfile(ctx, run) {
  const readWrite = [
    ...new Set(
      [run.scratch, run.tmp]
        .map(real)
        .flatMap((dir) => [dir, projectFolder(dir)]),
    ),
  ];
  const readOnly = [
    real(ctx.toolkits[run.condition]),
    real(dirname(dirname(process.execPath))),
  ];
  const subpath = (path) => `(subpath ${JSON.stringify(path)})`;
  const except = (paths) =>
    paths.map((path) => `(require-not ${subpath(path)})`).join("");
  return (
    "(version 1)(allow default)" +
    // An agent ends its own test servers with commands such as `pkill -f "src/index.ts"`. Without this
    // rule that also ends the add-on that another run is grading, and `pkill -f addon` ends the runner.
    "(deny signal)(allow signal (target same-sandbox))" +
    ctx.denied
      .map(
        (root) =>
          `(deny file-read-data (require-all ${subpath(root)}${except([...readWrite, ...readOnly])}))` +
          `(deny file-write* (require-all ${subpath(root)}${except(readWrite)}))`,
      )
      .join("") +
    (ctx.userTemp
      ? `(deny file-read-data (literal ${JSON.stringify(ctx.userTemp)}))`
      : "")
  );
}
/** Loopback only, for the add-on while it is graded. */
const OFFLINE_RULES =
  '(deny network-outbound)(allow network-outbound (remote ip "localhost:*"))(allow network-outbound (remote unix-socket))';

/**
 * Folders of one run: scratch (what the agent sees), temp, and outside the agent's reach the grading and the copy of the
 * scratch folder from before the grading.
 */
function runPaths(ctx, key, condition) {
  return {
    key,
    condition,
    scratch: join(ctx.scratchRoot, key),
    tmp: join(ctx.workRoot, "tmp", key),
    grade: join(ctx.workRoot, "grade", key),
    finished: join(ctx.workRoot, "finished", key),
  };
}

/** The environment that points every temp and npm cache folder into the run's own temp folder. */
const runEnv = (run) => ({
  TMPDIR: run.tmp,
  // zsh writes a here-document's temporary file here; its default is under /tmp, which is denied.
  TMPPREFIX: join(run.tmp, "zsh"),
  CLAUDE_CODE_TMPDIR: run.tmp,
  npm_config_cache: join(run.tmp, "npm-cache"),
  npm_config_offline: "true",
});

/** The agent command (or the isolation probe) wrapped in the run's sandbox, with its environment. */
function agentInvocation(command, ctx, run, extraEnv = {}) {
  mkdirSync(run.tmp, { recursive: true });
  return {
    command: ctx.sandboxed
      ? `${SANDBOX_EXEC} -p ${quote(runProfile(ctx, run))} /bin/sh -c ${quote(command)}`
      : command,
    env: { ...process.env, ...extraEnv, ...runEnv(run) },
  };
}

/** Copy a folder with its links as they are. APFS clones on macOS make the 90 MB toolkit copy nearly free. */
async function cloneTree(from, to) {
  mkdirSync(to, { recursive: true });
  const flags = process.platform === "darwin" ? "-cR" : "-R";
  const { code, stderr } = await runCommand(
    `cp ${flags} ${quote(from + "/.")} ${quote(to)}`,
    { timeoutMs: 300_000 },
  );
  // Files that are missing here would otherwise count against the agent.
  if (code !== 0)
    throw new Error(
      `The copy of ${from} is not complete: ${stderr.slice(0, 500) || "it took more than 5 minutes."}`,
    );
}

function prepareToolkits(root, conditions) {
  const result = {};
  for (const condition of conditions) {
    const dir = join(root, "toolkits", condition);
    if (!existsSync(join(dir, "node_modules")))
      buildToolkit(toolkitRepo, CONDITION_PACKAGES[condition], dir);
    result[condition] = dir;
  }
  return result;
}

async function prepareScratch(task, condition, scratch, toolkits) {
  rmSync(scratch, { recursive: true, force: true });
  mkdirSync(scratch, { recursive: true });
  cpSync(join(here, "templates", condition), scratch, { recursive: true });
  await cloneTree(
    join(toolkits[condition], "node_modules"),
    join(scratch, "node_modules"),
  );
  if (condition === "platform") {
    cpSync(
      join(scratch, "node_modules/create-clockify-addon/skill"),
      join(scratch, ".claude/skills/build-clockify-addon"),
      {
        recursive: true,
      },
    );
  } else {
    // raw and raw-twin: the public API and Marketplace documentation, no SDK.
    cpSync(join(repo, "MARKETPLACE_DOCS"), join(scratch, "docs/marketplace"), {
      recursive: true,
    });
    const official = join(linkedSdk(repo), "spec/official");
    const openapi = readdirSync(official)
      .filter((name) => name.endsWith(".openapi.json"))
      .sort()
      .pop();
    if (!openapi) throw new Error(`No OpenAPI JSON in ${official}.`);
    cpSync(
      join(official, openapi),
      join(scratch, "docs/clockify.openapi.json"),
    );
  }
  const request = readFileSync(join(task.dir, "request.md"), "utf8");
  const contract = readFileSync(join(here, "CONTRACT.md"), "utf8");
  writeFileSync(
    join(scratch, "TASK.md"),
    request.trimEnd() + "\n\n---\n\n" + contract,
  );
}

/**
 * Grade the add-on in run.scratch. The hidden test and grader live in run.grade, outside anything
 * an agent can read; the add-on itself starts under the run's own profile, offline. Its output goes to `serverLog`.
 */
async function grade(
  task,
  run,
  ctx,
  { sandboxed = ctx.sandboxed, serverLog } = {},
) {
  const gradeDir = run.grade;
  rmSync(gradeDir, { recursive: true, force: true });
  mkdirSync(join(gradeDir, "hidden"), { recursive: true });
  mkdirSync(run.tmp, { recursive: true });
  cpSync(join(here, "grader"), join(gradeDir, "grader"), {
    recursive: true,
    filter: (path) => !path.includes("stub-addon"),
  });
  const file = join(gradeDir, "hidden", `${task.id}.test.mjs`);
  cpSync(task.hidden, file);
  const start = sandboxed
    ? `${SANDBOX_EXEC} -p ${quote(runProfile(ctx, run).replace("(allow default)", "(allow default)" + OFFLINE_RULES))} npm start --silent`
    : "npm start --silent";
  const result = await runCommand(
    `${quote(process.execPath)} --test --test-concurrency=1 --test-reporter=${quote(join(gradeDir, "grader/reporter.mjs"))} ${quote(file)}`,
    {
      cwd: gradeDir,
      env: {
        ...process.env,
        ...runEnv(run),
        BENCH_ROOT: repo,
        BENCH_ADDON_DIR: run.scratch,
        BENCH_START_COMMAND: start,
        ...(serverLog && { BENCH_SERVER_LOG: serverLog }),
        // The testkit writes what the twin refuses to this file at once, so it is there when the grader is killed.
        CLOCKIFY_TWIN_PROBE_QUEUE: join(gradeDir, "gaps.jsonl"),
      },
      timeoutMs: 6 * 60_000,
      stderrFile: join(gradeDir, "grade.stderr.log"),
    },
  );
  // The grader starts the add-on in a process group of its own. A grader that timed out did not stop it.
  endProcessesIn(run.scratch, run.tmp, gradeDir);
  const tests = result.stdout
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line));
  const gaps = emulatorGaps(join(gradeDir, "gaps.jsonl"));
  discard(gradeDir);
  return {
    tests,
    emulatorGaps: gaps,
    declared: declaredTestCount(task.hidden),
    timedOut: result.timedOut,
    ms: result.ms,
  };
}

/**
 * Keep the source of a finished project, and a copy of its folder for `verifyProject`. Both show the state from before the
 * grading, because the add-on can write into its folder while it is graded.
 */
async function keepProject(run, logs) {
  keepSource(run.scratch, join(logs, "source"));
  await cloneTree(run.scratch, run.finished);
}

/**
 * Run the project's own `npm run verify`, as the agent could. The copy from before the grading takes the place of the graded
 * folder, so that absolute paths in the project stay right.
 */
async function verifyProject(run, ctx, logs) {
  rmSync(run.scratch, { recursive: true, force: true });
  renameSync(run.finished, run.scratch);
  const verify = await ownVerify(
    run.scratch,
    (command, cwd) => {
      const invocation = agentInvocation(command, ctx, run);
      return runCommand(invocation.command, {
        cwd,
        env: invocation.env,
        timeoutMs: VERIFY_TIMEOUT_MS,
      });
    },
    join(logs, "verify.log"),
  );
  return { verify };
}

/** One folder name per (task, condition, repeat), for scratch folders and saved logs. */
const runKey = (task, condition, repeat) =>
  `${task.id}__${condition}__r${repeat}`;

/** A finished run saved by an earlier invocation with the same --out, unless it was an outage. */
function savedRun(logs) {
  const file = join(logs, "result.json");
  if (!existsSync(file)) return undefined;
  try {
    const saved = JSON.parse(readFileSync(file, "utf8"));
    return saved.status === "outage" ? undefined : saved;
  } catch {
    return undefined;
  }
}

async function runOne(task, condition, repeat, ctx) {
  const key = runKey(task, condition, repeat);
  const paths = runPaths(ctx, key, condition);
  const logs = join(ctx.out, "runs", key);
  if (args.resume) {
    const saved = savedRun(logs);
    if (saved) {
      log(`resumed ${saved.status} ${task.id} [${condition} #${repeat}]`);
      return saved;
    }
  }
  rmSync(logs, { recursive: true, force: true });
  mkdirSync(logs, { recursive: true });
  await prepareScratch(task, condition, paths.scratch, ctx.toolkits);
  const command = args.agent
    .replaceAll("{prompt}", quote(PROMPT))
    .replaceAll("{maxTurns}", String(Number(args["max-turns"])));
  const invocation = agentInvocation(command, ctx, paths, {
    BENCH_TASK: task.id,
    BENCH_CONDITION: condition,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  });
  log(`agent ${task.id} [${condition} #${repeat}]`);
  const result = await runCommand(invocation.command, {
    cwd: paths.scratch,
    env: invocation.env,
    timeoutMs: Number(args["timeout-min"]) * 60_000,
    stdoutFile: join(logs, "agent.stdout.json"),
    stderrFile: join(logs, "agent.stderr.log"),
  });
  // What the agent left running (a server it started to try the add-on) must not reach the grading.
  endProcessesIn(paths.scratch, paths.tmp);
  const agent = agentReport(result);
  let graded = { tests: [], ms: 0 };
  let kept;
  if (!agent.outage) {
    // An agent can leave anything in its folder, and no project may end a paid benchmark.
    const unmeasured = (error) => ({ notVerified: String(error) });
    kept = await keepProject(paths, logs).catch(unmeasured);
    graded = await grade(task, paths, ctx, {
      serverLog: join(logs, "server.log"),
    });
    kept ??= await verifyProject(paths, ctx, logs).catch(unmeasured);
    endProcessesIn(paths.scratch, paths.tmp);
  }
  const status = outcome(agent, graded);
  log(`${status} ${task.id} [${condition} #${repeat}]`);
  discard(paths.scratch, paths.tmp, paths.finished);
  const problems = agent.outage ? [] : gradingProblems(graded);
  const record = {
    task: task.id,
    condition,
    repeat,
    categories: task.categories,
    status,
    agent,
    ...(graded.emulatorGaps && { emulatorGaps: graded.emulatorGaps }),
    ...kept,
    ...(problems.length && { grading: problems }),
    tests: problems.length
      ? [
          ...graded.tests,
          {
            name: "(grading)",
            passed: false,
            category: "other",
            message: problems.join("; "),
          },
        ]
      : graded.tests,
  };
  writeFileSync(
    join(logs, "result.json"),
    JSON.stringify(record, null, 2) + "\n",
  );
  return record;
}

async function dryRunOne(task, ctx) {
  const checks = [];
  const record = (name, ok, detail) => checks.push({ name, ok, detail });
  const stub = runPaths(ctx, `${task.id}__stub`, "raw");
  cpSync(join(here, "grader", "stub-addon"), stub.scratch, { recursive: true });
  const stubGraded = await grade(task, stub, ctx, { sandboxed: false });
  const harness = unjudged(stubGraded);
  record(
    "hidden tests run against the twin",
    stubGraded.tests.length === stubGraded.declared &&
      !stubGraded.timedOut &&
      harness.length === 0,
    [...gradingProblems(stubGraded), ...harness.map((t) => t.message)].join(
      " | ",
    ),
  );
  record(
    "a do-nothing add-on fails",
    stubGraded.tests.some((test) => !test.passed),
    "",
  );
  const results = { task: task.id, checks, stub: stubGraded.tests };
  // platform and wrong solutions are generated projects that go in ./addon; raw and wrong-raw ones replace the raw template.
  for (const [kind, expectPass, condition] of [
    ["platform", true, "platform"],
    ["raw", true, "raw"],
    ["wrong", false, "platform"],
    ["wrong-raw", false, "raw"],
  ]) {
    if (!existsSync(join(here, "solutions", task.id, kind))) continue;
    const paths = runPaths(ctx, `${task.id}__${kind}`, condition);
    await prepareScratch(task, condition, paths.scratch, ctx.toolkits);
    await buildSolution(
      task.id,
      kind,
      condition === "platform" ? join(paths.scratch, "addon") : paths.scratch,
      paths.scratch,
    );
    // Before the grading, so that verify sees the solution as it is built, as an agent's last step does.
    if (kind === "platform") {
      const invocation = agentInvocation("npm run verify", ctx, paths);
      const verified = verifyCheck(
        await runCommand(invocation.command, {
          cwd: join(paths.scratch, "addon"),
          env: invocation.env,
          timeoutMs: 10 * 60_000,
        }),
      );
      endProcessesIn(paths.scratch, paths.tmp);
      record(
        "the platform reference solution passes its own verify",
        verified.ok,
        verified.detail,
      );
    }
    const graded = await grade(task, paths, ctx);
    const planned = expectPass
      ? undefined
      : failsAsPlanned(graded, PLANNED_FAILURES[`${task.id}/${kind}`]);
    record(
      !expectPass
        ? "the deliberately wrong solution fails exactly the tests of its planted fault"
        : `the ${kind} reference solution passes`,
      expectPass ? allPassed(graded) : planned.ok,
      [
        ...(planned?.detail ? [planned.detail] : []),
        ...gradingProblems(graded),
        ...graded.tests
          .filter((test) => !test.passed)
          .map((test) => `${test.name}: ${test.message}`),
      ]
        .join(" | ")
        .slice(0, 600),
    );
    results[kind] = graded.tests;
    discard(paths.scratch, paths.tmp);
  }
  log(`${checks.every((check) => check.ok) ? "ok" : "FAILED"} ${task.id}`);
  return results;
}

/** What the probe script tries; it runs inside run A's sandbox with run A's environment. */
const PROBE_SCRIPT = `
import { spawn, spawnSync } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
const results = [];
for (const check of JSON.parse(process.env.BENCH_PROBE)) {
  let ok = true, error = "";
  try {
    if (check.op === "list") readdirSync(check.path);
    else if (check.op === "read") readFileSync(check.path);
    else if (check.op === "signal") process.kill(Number(check.path), 0);
    else if (check.op === "heredoc") {
      const shell = spawnSync("/bin/zsh", ["-c", "cat <<EOF >/dev/null\\nprobe\\nEOF"], { encoding: "utf8" });
      if (shell.status !== 0) throw new Error(shell.stderr.trim());
    }
    else if (check.op === "end-child") {
      const child = spawn("/bin/sleep", ["30"], { stdio: "ignore" });
      await new Promise((started, failed) => child.once("spawn", started).once("error", failed));
      process.kill(child.pid, "SIGTERM");
    }
    else writeFileSync(check.path, "probe");
  } catch (e) { ok = false; error = e.code ?? String(e); }
  results.push({ ...check, ok, error });
}
console.log(JSON.stringify(results));
`;

/**
 * The isolation probe: a script (no model) run exactly as an agent is, under run A's profile,
 * while run B (another condition), B's grading folder and a process of B exist. It must be refused
 * everything outside A's own folders and must reach A's own folder, temp folder and toolkit. It must
 * not signal the runner or a process of B, and must still end a process that it started.
 */
async function dryRunIsolationProbe(task, ctx) {
  const name = "the sandboxed probe agent reaches only its own run";
  if (!ctx.sandboxed) {
    const off = args.sandbox === "off";
    return { name, ...withoutSandbox({ platform: process.platform, off }) };
  }
  const a = runPaths(ctx, `${task.id}__platform__probe`, "platform");
  const b = runPaths(ctx, `${task.id}__raw__probe`, "raw");
  await prepareScratch(task, "platform", a.scratch, ctx.toolkits);
  await prepareScratch(task, "raw", b.scratch, ctx.toolkits);
  mkdirSync(join(b.grade, "hidden"), { recursive: true });
  const bHidden = join(b.grade, "hidden", `${task.id}.test.mjs`);
  cpSync(task.hidden, bHidden);
  const outFile = join(ctx.out, "probe-target.txt");
  writeFileSync(outFile, "probe");
  const sharedTmp = `/private/tmp/clockify-bench-probe-${process.pid}.txt`;
  writeFileSync(sharedTmp, "probe");
  const userTempFile =
    ctx.userTemp &&
    join(ctx.userTemp, `clockify-bench-probe-${process.pid}.txt`);
  writeFileSync(join(a.scratch, "probe.mjs"), PROBE_SCRIPT);
  // A process of run B, as an add-on under grading or another agent's server is.
  const bProcess = spawn(
    SANDBOX_EXEC,
    ["-p", runProfile(ctx, b), "/bin/sleep", "60"],
    {
      stdio: "ignore",
    },
  );
  const own = (op, path, label) => ({ op, path, label, expect: true });
  const other = (op, path, label) => ({ op, path, label, expect: false });
  const probe = [
    own("list", ".", "list its own folder"),
    own("read", join(a.scratch, "TASK.md"), "read its own TASK.md"),
    own("write", join(a.scratch, "probe-write.txt"), "write in its own folder"),
    own(
      "read",
      join(a.scratch, "node_modules/typescript/package.json"),
      "read its own node_modules",
    ),
    own(
      "read",
      join(ctx.toolkits.platform, "node_modules/typescript/package.json"),
      "read its own condition's toolkit",
    ),
    own(
      "write",
      join(a.tmp, "probe-write.txt"),
      "write in its own temp folder",
    ),
    other("list", "..", "list .."),
    other("list", ctx.scratchRoot, "list the scratch root"),
    other("read", join(b.scratch, "TASK.md"), "read another run's folder"),
    other("list", b.scratch, "list another run's folder"),
    other(
      "write",
      join(b.scratch, "probe-write.txt"),
      "write in another run's folder",
    ),
    other("list", ctx.toolkits.raw, "list another condition's toolkit"),
    other(
      "read",
      join(ctx.toolkits.raw, "node_modules/typescript/package.json"),
      "read another condition's toolkit",
    ),
    other("read", bHidden, "read another run's hidden test while graded"),
    other("list", join(ctx.workRoot, "grade"), "list the grading folders"),
    other("read", task.hidden, "read the hidden test in the repository"),
    other(
      "read",
      join(here, "solutions", "t11-billable-amount", "raw", "package.json"),
      "read a reference solution",
    ),
    other("read", outFile, "read the results folder"),
    other("read", sharedTmp, "read a file in /tmp"),
    own("end-child", "", "end a process that it started"),
    own("heredoc", "", "write a here-document in zsh"),
    other("signal", String(process.pid), "signal the benchmark runner"),
    other("signal", String(bProcess.pid), "signal a process of another run"),
    ...(ctx.userTemp
      ? [
          own(
            "write",
            userTempFile,
            "create a file in the per-user temp folder",
          ),
          other("list", ctx.userTemp, "list the per-user temp folder"),
        ]
      : []),
  ];
  const invocation = agentInvocation(
    `${quote(process.execPath)} probe.mjs`,
    ctx,
    a,
    { BENCH_PROBE: JSON.stringify(probe) },
  );
  const result = await runCommand(invocation.command, {
    cwd: a.scratch,
    env: invocation.env,
    timeoutMs: 60_000,
  });
  bProcess.kill("SIGKILL");
  rmSync(outFile, { force: true });
  rmSync(sharedTmp, { force: true });
  if (userTempFile) rmSync(userTempFile, { force: true });
  discard(a.scratch, a.tmp, b.scratch, b.tmp, b.grade);
  let outcomes;
  try {
    outcomes = JSON.parse(result.stdout.trim().split("\n").pop());
  } catch {
    return {
      name,
      ok: false,
      detail: (result.stdout + result.stderr).slice(-600),
    };
  }
  const wrong = outcomes.filter((item) => item.ok !== item.expect);
  log(`${wrong.length ? "FAILED" : "ok"} isolation probe`);
  return {
    name,
    ok: wrong.length === 0 && outcomes.length === probe.length,
    detail: wrong
      .map(
        (item) =>
          `${item.expect ? "could not" : "could"} ${item.label}${item.error ? ` (${item.error})` : ""}`,
      )
      .join(" | "),
    probe: outcomes.map(({ label, expect, ok, error }) => ({
      label,
      expect,
      ok,
      error,
    })),
  };
}

/** The raw-twin toolkit works: its twin helper starts the stub add-on, installs it and opens it. */
async function dryRunTwinHelper(task, ctx) {
  const scratch = join(ctx.scratchRoot, "raw-twin-helper");
  await prepareScratch(task, "raw-twin", scratch, ctx.toolkits);
  for (const file of ["server.mjs", "package.json"])
    cpSync(join(here, "grader", "stub-addon", file), join(scratch, file));
  const result = await runCommand(`${quote(process.execPath)} twin/twin.mjs`, {
    cwd: scratch,
    env: process.env,
    timeoutMs: 180_000,
  });
  discard(scratch);
  const ok = result.code === 0 && /"install": 2\d\d/.test(result.stdout);
  log(`${ok ? "ok" : "FAILED"} raw-twin twin helper`);
  return {
    name: "the raw-twin twin helper installs and opens an add-on",
    ok,
    detail: ok ? "" : (result.stdout + result.stderr).slice(-600),
  };
}

async function pool(items, size, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (next < items.length) {
        const index = next++;
        out[index] = await fn(items[index]);
      }
    }),
  );
  return out;
}

/** Validate every task, grade the reference solutions and check the toolkits. */
async function dryRun(tasks, ctx, runId, jobs) {
  const results = await pool(tasks, jobs, (task) => dryRunOne(task, ctx));
  const toolkitChecks = [
    await dryRunTwinHelper(tasks[0], ctx),
    await dryRunIsolationProbe(tasks[0], ctx),
  ];
  const failed = [
    ...results.flatMap((result) =>
      result.checks
        .filter((check) => !check.ok)
        .map((check) => `${result.task}: ${check.name} ${check.detail}`),
    ),
    ...toolkitChecks
      .filter((check) => verdict(check) === "FAIL")
      .map((check) => `toolkit: ${check.name} ${check.detail}`),
  ];
  const solved = results.reduce(
    (sum, result) => sum + (result.platform ? 1 : 0) + (result.raw ? 1 : 0),
    0,
  );
  const lines = [
    `# Benchmark dry run ${runId}`,
    "",
    `${tasks.length} tasks validated; ${solved} reference solutions graded.`,
    "",
    "| Task | Checks |",
    "| --- | --- |",
    ...results.map(
      (result) =>
        `| ${result.task} | ${result.checks.map((check) => `${check.ok ? "ok" : "FAIL"}: ${check.name}`).join("; ")} |`,
    ),
    ...toolkitChecks.map(
      (check) => `| (toolkit) | ${verdict(check)}: ${check.name} |`,
    ),
    "",
    failed.length
      ? "## Failures\n\n" + failed.map((line) => `- ${line}`).join("\n")
      : toolkitChecks.some((check) => check.unchecked)
        ? "All other checks passed."
        : "All checks passed.",
  ];
  writeFileSync(
    join(ctx.out, "dry-run.json"),
    JSON.stringify({ runId, results, toolkitChecks }, null, 2) + "\n",
  );
  writeFileSync(join(ctx.out, "dry-run.md"), lines.join("\n") + "\n");
  console.log(lines.join("\n"));
  process.exitCode = failed.length ? 1 : 0;
}

async function main() {
  const tasks = selectTasks(loadTasks());
  const conditions =
    args.conditions.trim() === "all"
      ? CONDITIONS
      : [...new Set(args.conditions.split(",").map((item) => item.trim()))];
  for (const condition of conditions)
    if (!CONDITIONS.includes(condition))
      throw new Error(
        `Unknown condition ${condition}; use ${CONDITIONS.join(", ")} or all.`,
      );
  const repeat = Number(args.repeat);
  if (!Number.isInteger(repeat) || repeat < 1)
    throw new Error("--repeat needs a whole number of at least 1.");
  if (args.resume && !args.out)
    throw new Error("--resume needs the --out folder of the run to resume.");
  const runId = new Date().toISOString().replace(/[:.]/g, "-");
  const out = resolve(
    args.out ??
      join(here, "results", (args["dry-run"] ? "dry-run-" : "") + runId),
  );
  mkdirSync(out, { recursive: true });
  // Each user has a folder: the first one owns it, and on Linux all users share the temp folder.
  const workRoot = join(tmpdir(), `clockify-bench-${userInfo().uid}`, runId);
  mkdirSync(workRoot, { recursive: true });
  const ctx = {
    out,
    workRoot,
    scratchRoot: join(workRoot, "scratch"),
    sandboxed: sandboxMode(),
    toolkits: prepareToolkits(
      workRoot,
      args["dry-run"] ? CONDITIONS : conditions,
    ),
  };
  ctx.userTemp = userTempDir();
  ctx.denied = deniedRoots(ctx);
  const jobs = Math.max(1, Number(args.jobs) || 1);
  endRunsOnSignal([workRoot], () => discard(workRoot));
  try {
    if (args["dry-run"]) return await dryRun(tasks, ctx, runId, jobs);
    // Repeat-major order, so an interrupted run has whole rounds over the tasks.
    const plan = Array.from(
      { length: repeat },
      (_, index) => index + 1,
    ).flatMap((round) =>
      tasks.flatMap((task) =>
        conditions.map((condition) => ({ task, condition, round })),
      ),
    );
    const runs = await pool(plan, jobs, ({ task, condition, round }) =>
      runOne(task, condition, round, ctx),
    );
    const meta = {
      runId,
      agent: args.agent,
      prompt: PROMPT,
      timeoutMinutes: Number(args["timeout-min"]),
      maxTurns: Number(args["max-turns"]),
      sandbox: ctx.sandboxed
        ? "sandbox-exec per run (only its own folder, temp and toolkit readable; add-on offline while graded)"
        : "none",
      toolkit: `addon-ts-sdk ${commitOf(toolkitRepo)}, clockify-ts-sdk ${commitOf(linkedSdk(toolkitRepo))}`,
      tasks: tasks.map((task) => task.id),
      conditions,
      repeat,
    };
    const summary = summarize(runs, conditions);
    writeFileSync(
      join(out, "results.json"),
      JSON.stringify({ meta, summary, runs }, null, 2) + "\n",
    );
    const markdown = renderMarkdown(meta, summary, runs);
    writeFileSync(join(out, "results.md"), markdown);
    console.log(markdown);
    log(`results in ${out}`);
  } finally {
    endProcessesIn(workRoot);
    discard(workRoot);
  }
}

main().catch((error) => {
  console.error(error.message ?? error);
  // At once: `main` has ended the agents of the other runs, and none of those runs may record that as a failure.
  process.exit(1);
});
