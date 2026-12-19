#!/usr/bin/env node
// Agent benchmark runner (capability 13). See benchmark/README.md.
//
//   node benchmark/run.mjs                       5-task default sample, platform and raw
//   node benchmark/run.mjs --tasks all --jobs 4  every task
//   node benchmark/run.mjs --conditions all --repeat 3 --out <dir> [--resume]
//   node benchmark/run.mjs --dry-run             validate every task and grade the reference solutions
import { spawn } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { buildToolkit, CONDITION_PACKAGES } from "./lib/toolkit.mjs";
import { renderMarkdown, summarize } from "./lib/results.mjs";

const here = import.meta.dirname;
const repo = resolve(here, "..");
const sibling = resolve(repo, "..", "clockify-ts-sdk");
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

/** Hide this repository and its sibling (hidden tests, solutions, SDK sources) from the agent. */
function agentProfile() {
  const denied = [repo, sibling]
    .filter(existsSync)
    .map((path) => realpathSync(path));
  return (
    "(version 1)(allow default)" +
    denied
      .map(
        (path) =>
          `(deny file-read* file-write* (subpath ${JSON.stringify(path)}))`,
      )
      .join("")
  );
}
/** Loopback only, for the add-on while it is graded. */
const OFFLINE_PROFILE =
  '(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote ip "localhost:*"))(allow network-outbound (remote unix-socket))';

function run(command, { cwd, env, timeoutMs, stdoutFile, stderrFile }) {
  return new Promise((done) => {
    const started = Date.now();
    const child = spawn(command, {
      cwd,
      env,
      shell: true,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on(
      "data",
      (chunk) => (stderr = (stderr + chunk).slice(-200_000)),
    );
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {}
    }, timeoutMs);
    child.on("close", (code) => {
      clearTimeout(timer);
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

function cloneTree(from, to) {
  // APFS clones on macOS make the 90 MB toolkit copy nearly free; elsewhere, a plain copy.
  if (process.platform === "darwin") {
    mkdirSync(to, { recursive: true });
    return run(`cp -cR ${quote(from + "/.")} ${quote(to)}`, {
      timeoutMs: 300_000,
    });
  }
  cpSync(from, to, { recursive: true });
  return Promise.resolve();
}

async function prepareToolkits(root, conditions) {
  const result = {};
  for (const condition of conditions) {
    const dir = join(root, "toolkits", condition);
    if (!existsSync(join(dir, "node_modules")))
      buildToolkit(repo, CONDITION_PACKAGES[condition], dir);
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
    const official = join(sibling, "spec/official");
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

async function grade(task, scratch, sandboxed) {
  const gradeDir = join(scratch, ".grade");
  rmSync(gradeDir, { recursive: true, force: true });
  mkdirSync(join(gradeDir, "hidden"), { recursive: true });
  cpSync(join(here, "grader"), join(gradeDir, "grader"), {
    recursive: true,
    filter: (path) => !path.includes("stub-addon"),
  });
  const file = join(gradeDir, "hidden", `${task.id}.test.mjs`);
  cpSync(task.hidden, file);
  const start = sandboxed
    ? `${SANDBOX_EXEC} -p ${quote(OFFLINE_PROFILE)} npm start --silent`
    : "npm start --silent";
  const result = await run(
    `${quote(process.execPath)} --test --test-concurrency=1 --test-reporter=${quote(join(gradeDir, "grader/reporter.mjs"))} ${quote(file)}`,
    {
      cwd: gradeDir,
      env: {
        ...process.env,
        BENCH_ROOT: repo,
        BENCH_ADDON_DIR: scratch,
        BENCH_START_COMMAND: start,
      },
      timeoutMs: 6 * 60_000,
      stderrFile: join(gradeDir, "grade.stderr.log"),
    },
  );
  const tests = result.stdout
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line));
  if (!args.keep) rmSync(gradeDir, { recursive: true, force: true });
  return { tests, timedOut: result.timedOut, ms: result.ms };
}

const OUTAGE =
  /overloaded|\b529\b|\b5\d\d\b.*api|rate.?limit|usage limit|api error|ECONNRESET|ETIMEDOUT|ENOTFOUND|network error/i;

function agentReport(result) {
  let json;
  try {
    const text = result.stdout.trim();
    json = JSON.parse(text.slice(text.indexOf("{")));
  } catch {}
  const usage = json?.usage ?? {};
  const report = {
    exitCode: result.code,
    timedOut: result.timedOut,
    ms: result.ms,
    costUsd:
      typeof json?.total_cost_usd === "number" ? json.total_cost_usd : null,
    turns: json?.num_turns ?? null,
    tokens: {
      input: usage.input_tokens ?? 0,
      output: usage.output_tokens ?? 0,
      cacheRead: usage.cache_read_input_tokens ?? 0,
      cacheWrite: usage.cache_creation_input_tokens ?? 0,
    },
    subtype: json?.subtype ?? null,
    isError: json?.is_error === true,
  };
  const failed = result.code !== 0 || report.isError;
  report.outage =
    failed &&
    !result.timedOut &&
    OUTAGE.test((json?.result ?? "") + "\n" + result.stderr.slice(-5000));
  return report;
}

function outcome(agent, graded) {
  if (agent?.outage) return "outage";
  if (agent?.timedOut) return "timeout";
  if (graded.tests.some((test) => test.category === "harness"))
    return "harness-error";
  const passed =
    graded.tests.length > 0 && graded.tests.every((test) => test.passed);
  return passed ? "passed" : "failed";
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
  const scratch = join(ctx.scratchRoot, key);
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
  await prepareScratch(task, condition, scratch, ctx.toolkits);
  const command = args.agent
    .replaceAll("{prompt}", quote(PROMPT))
    .replaceAll("{maxTurns}", String(Number(args["max-turns"])));
  const wrapped = ctx.sandboxed
    ? `${SANDBOX_EXEC} -p ${quote(agentProfile())} /bin/sh -c ${quote(command)}`
    : command;
  log(`agent ${task.id} [${condition} #${repeat}]`);
  const result = await run(wrapped, {
    cwd: scratch,
    env: {
      ...process.env,
      BENCH_TASK: task.id,
      BENCH_CONDITION: condition,
      npm_config_offline: "true",
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    },
    timeoutMs: Number(args["timeout-min"]) * 60_000,
    stdoutFile: join(logs, "agent.stdout.json"),
    stderrFile: join(logs, "agent.stderr.log"),
  });
  const agent = agentReport(result);
  const graded = agent.outage
    ? { tests: [], ms: 0 }
    : await grade(task, scratch, ctx.sandboxed);
  const status = outcome(agent, graded);
  log(`${status} ${task.id} [${condition} #${repeat}]`);
  if (!args.keep) rmSync(scratch, { recursive: true, force: true });
  const record = {
    task: task.id,
    condition,
    repeat,
    categories: task.categories,
    status,
    agent,
    tests: graded.tests,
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
  const stubScratch = join(ctx.scratchRoot, `${task.id}__stub`);
  cpSync(join(here, "grader", "stub-addon"), stubScratch, { recursive: true });
  const stub = await grade(task, stubScratch, false);
  const harness = stub.tests.filter((test) =>
    ["harness", "setup"].includes(test.category),
  );
  record(
    "hidden tests run against the twin",
    stub.tests.length > 0 && harness.length === 0,
    harness.map((t) => t.message).join(" | "),
  );
  record(
    "a do-nothing add-on fails",
    stub.tests.some((test) => !test.passed),
    "",
  );
  const results = { task: task.id, checks, stub: stub.tests };
  // platform and wrong solutions are generated projects that go in ./addon; raw ones replace the raw template.
  for (const [kind, expectPass, condition] of [
    ["platform", true, "platform"],
    ["raw", true, "raw"],
    ["wrong", false, "platform"],
  ]) {
    const solution = join(here, "solutions", task.id, kind);
    if (!existsSync(solution)) continue;
    const scratch = join(ctx.scratchRoot, `${task.id}__${kind}`);
    await prepareScratch(task, condition, scratch, ctx.toolkits);
    cpSync(
      solution,
      condition === "platform" ? join(scratch, "addon") : scratch,
      { recursive: true },
    );
    const graded = await grade(task, scratch, ctx.sandboxed);
    const allPass =
      graded.tests.length > 0 && graded.tests.every((test) => test.passed);
    record(
      kind === "wrong"
        ? "the deliberately wrong solution fails"
        : `the ${kind} reference solution passes`,
      expectPass
        ? allPass
        : !allPass && !graded.tests.some((test) => test.category === "harness"),
      graded.tests
        .filter((test) => !test.passed)
        .map((test) => `${test.name}: ${test.message}`)
        .join(" | ")
        .slice(0, 600),
    );
    results[kind] = graded.tests;
    if (!args.keep) rmSync(scratch, { recursive: true, force: true });
  }
  log(`${checks.every((check) => check.ok) ? "ok" : "FAILED"} ${task.id}`);
  return results;
}

/** The raw-twin toolkit works: its twin helper starts the stub add-on, installs it and opens it. */
async function dryRunTwinHelper(task, ctx) {
  const scratch = join(ctx.scratchRoot, "raw-twin-helper");
  await prepareScratch(task, "raw-twin", scratch, ctx.toolkits);
  for (const file of ["server.mjs", "package.json"])
    cpSync(join(here, "grader", "stub-addon", file), join(scratch, file));
  const result = await run(`${quote(process.execPath)} twin/twin.mjs`, {
    cwd: scratch,
    env: process.env,
    timeoutMs: 180_000,
  });
  if (!args.keep) rmSync(scratch, { recursive: true, force: true });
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
  const workRoot = join(tmpdir(), "clockify-bench", runId);
  const ctx = {
    out,
    scratchRoot: join(workRoot, "scratch"),
    sandboxed: sandboxMode(),
    toolkits: await prepareToolkits(
      workRoot,
      args["dry-run"] ? CONDITIONS : conditions,
    ),
  };
  const jobs = Math.max(1, Number(args.jobs) || 1);
  try {
    if (args["dry-run"]) {
      const results = await pool(tasks, jobs, (task) => dryRunOne(task, ctx));
      const toolkitChecks = [await dryRunTwinHelper(tasks[0], ctx)];
      const failed = [
        ...results.flatMap((result) =>
          result.checks
            .filter((check) => !check.ok)
            .map((check) => `${result.task}: ${check.name} ${check.detail}`),
        ),
        ...toolkitChecks
          .filter((check) => !check.ok)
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
          (check) =>
            `| (toolkit) | ${check.ok ? "ok" : "FAIL"}: ${check.name} |`,
        ),
        "",
        failed.length
          ? "## Failures\n\n" + failed.map((line) => `- ${line}`).join("\n")
          : "All checks passed.",
      ];
      writeFileSync(
        join(out, "dry-run.json"),
        JSON.stringify({ runId, results, toolkitChecks }, null, 2) + "\n",
      );
      writeFileSync(join(out, "dry-run.md"), lines.join("\n") + "\n");
      console.log(lines.join("\n"));
      process.exitCode = failed.length ? 1 : 0;
      return;
    }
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
        ? "sandbox-exec (repository hidden; add-on offline while graded)"
        : "none",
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
    if (!args.keep) rmSync(workRoot, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error.message ?? error);
  process.exitCode = 1;
});
