// Usage: node scripts/verify-examples.mjs <part>/<parts> [--list]
// Checks one part of the examples and of the shapes, or lists them.
//   An example  its `npm run verify`. The step for planted bugs ends there after a time limit, so it runs by itself here,
//               without a limit. When all that takes too long for one job, pieces of the bugs are items of their own.
//   A shape     all planted bugs of a new project from it. addon-sdk/tests/shapes.test.ts runs the rest of its verify.
// The folders decide what is in the list, so no project can lose a check between two jobs.
// A project only warns when a planted bug proves nothing, such as while a test takes no part. The examples and the shapes
// show how to check an add-on, so here such a warning fails too.
import { execFileSync, spawn } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { divide, secondsOf, times } from "./by-time.mjs";

/**
 * How many projects a job checks at once. Many tests wait for a database, for workerd or for a pause in real time, so one
 * project with four test processes leaves a part of the processor free.
 */
const atOnce = 2;
/**
 * How many cores the planted bugs of a project may use on Linux. `npm run planted` starts one test process for each, up
 * to four. With fewer at once, a test gives the same result more often.
 */
const cores = 3;
/** An example that took more seconds is several items: its checks, and pieces of its planted bugs. */
const tooLong = 450;
const plantedStep = /^npm run planted(?: |$)/;
const planted = "npm run planted";
const shapes = "create-clockify-addon/shapes";

const [share = "", option] = process.argv.slice(2);
const [part, parts] = share.split("/").map(Number);
if (!(part >= 1 && part <= parts) || ![undefined, "--list"].includes(option)) {
  console.error(
    "Usage: node scripts/verify-examples.mjs <part>/<parts> [--list]",
  );
  process.exit(2);
}

/**
 * How many pieces the planted bugs of an example make. An example in pieces keeps their number, which the table shows. A
 * piece runs the tests without a bug first, so more pieces cost more in all.
 */
const piecesOf = (name) =>
  Object.keys(times.projects).filter((item) => item.startsWith(`${name} `))
    .length || Math.ceil(secondsOf("projects", name) / tooLong);

const examples = readdirSync("examples")
  .filter((name) => existsSync(join("examples", name, "package.json")))
  .flatMap((name) => {
    const file = join("examples", name, "package.json");
    const { scripts = {} } = JSON.parse(readFileSync(file, "utf8"));
    // In a project with a spec, verify runs verify:steps and keeps the result for --ready.
    const script = scripts["verify:steps"] ?? scripts.verify;
    if (!script) throw new Error(`${file} has no verify script.`);
    const steps = script.split(" && ");
    const checks = steps.filter((step) => !plantedStep.test(step));
    const own = { name, folder: name, commands: [checks.join(" && ")] };
    if (checks.length === steps.length) return own;
    const count = piecesOf(name);
    if (count === 1) return { ...own, commands: [...own.commands, planted] };
    const pieces = Array.from({ length: count }, (_, index) => ({
      name: `${name} ${index + 1}/${count}`,
      folder: name,
      commands: [`${planted} -- --part ${index + 1}/${count}`],
    }));
    return [own, ...pieces];
  });
const projects = [
  ...examples,
  // A shape has no package.json. The creator writes it into each project, always with the step for planted bugs.
  ...readdirSync(shapes).map((shape) => ({
    name: `shapes/${shape}`,
    commands: [planted],
    shape,
  })),
];
const seconds = ({ name }) => secondsOf("projects", name);
/**
 * The work of this job. It runs `atOnce` of these at the same time, the slowest first. The job takes as long as the slower
 * of its rows, so the rows of all jobs share the work, and not the jobs. A job gets a second row after each has one.
 */
const mine = divide(projects, parts * atOnce, seconds, ({ name }) => name)
  .filter((_, row) => row % parts === part - 1)
  .flat()
  .sort((a, b) => seconds(b) - seconds(a));

/** A new project from a shape, made with the command that a person uses. */
function projectFrom(shape, directory) {
  symlinkSync(resolve("node_modules"), join(directory, "node_modules"), "dir");
  const creator = "create-clockify-addon/bin/create-clockify-addon.mjs";
  execFileSync(process.execPath, [creator, directory, "--shape", shape], {
    stdio: ["ignore", "ignore", "inherit"],
  });
}

/** The planted bugs of the first row run on the first cores, and those of the second row on the last ones. */
function onSomeCores(command, row) {
  const all = availableParallelism();
  if (process.platform !== "linux" || all <= cores) return command;
  if (!command.startsWith(planted)) return command;
  const first = row === 0 ? 0 : all - cores;
  return `taskset --cpu-list ${first}-${first + cores - 1} ${command}`;
}

/** Run all commands of the project, also after one that fails. Returns what is wrong. */
async function problemsOf({ name, commands, folder, shape }, row) {
  if (!shape) return problemsIn(name, join("examples", folder), commands, row);
  const directory = mkdtempSync(join(tmpdir(), "shape-"));
  try {
    projectFrom(shape, directory);
    return await problemsIn(name, directory, commands, row);
  } catch (error) {
    return [error.message];
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

async function problemsIn(name, cwd, commands, row) {
  const problems = [];
  for (const command of commands) {
    const problem = await problemIn(name, cwd, command, row);
    if (problem) problems.push(problem);
  }
  return problems;
}

async function problemIn(name, cwd, command, row) {
  console.log(`${name} | ${command}`);
  const child = spawn(onSomeCores(command, row), {
    cwd,
    shell: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const ended = new Promise((done, failed) => {
    child.once("error", failed);
    child.once("close", (code, signal) => done(signal ?? code));
  });
  const found = [];
  const show = async (input) => {
    for await (const line of createInterface({ input })) {
      console.log(`${name} | ${line}`);
      if (/^(?:error|warning) E_PLANTED/.test(line)) found.push(line);
    }
  };
  await Promise.all([show(child.stdout), show(child.stderr)]);
  const code = await ended;
  if (found.length) return `Its tests miss planted bugs:\n${found.join("\n")}`;
  if (code !== 0) return `${command} ended with ${code}.`;
}

if (option === "--list")
  console.log(mine.map(({ name }) => name + "\n").join(""));
else {
  if (!mine.length) console.log("This part has no project.");
  const results = [];
  const waiting = [...mine.entries()];
  const next = async (row) => {
    for (let one = waiting.shift(); one; one = waiting.shift()) {
      const [place, project] = one;
      const started = Date.now();
      const problems = await problemsOf(project, row);
      const took = Math.round((Date.now() - started) / 1000);
      results[place] = { name: project.name, problems, took };
    }
  };
  await Promise.all(Array.from({ length: atOnce }, (_, row) => next(row)));
  const problems = results.flatMap((one) =>
    one.problems.map((problem) => `${one.name}: ${problem}`),
  );
  if (results.length)
    console.log(
      `\nTimes: ${results.map(({ name, took }) => `${name} ${took} s`).join(", ")}`,
    );
  if (problems.length) console.error(`\n${problems.join("\n")}`);
  process.exitCode = problems.length ? 1 : 0;
}
