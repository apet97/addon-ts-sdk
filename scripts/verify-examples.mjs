// Usage: node scripts/verify-examples.mjs verify|planted <part>/<parts> [--list]
// Runs one part of the examples, or lists them.
//   verify   each project's `npm run verify`, without its step for planted bugs. That step ends after a time limit.
//   planted  all planted bugs of each project whose verify has that step.
// One list comes from the other, so no project can lose its planted bugs between the two jobs.
// A project only warns about a planted bug that no test notices. The examples show how to check an add-on, so here such
// a warning fails.
import { spawn } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { divide } from "./by-time.mjs";

/**
 * How many seconds an example took in a CI job: its verify without the planted bugs, and all its planted bugs. Each job
 * prints its times. A new example needs no entry. A wrong number only makes the parts uneven.
 */
const seconds = {
  "approval-payroll": { verify: 32, planted: 165 },
  "budget-alerts": { verify: 45, planted: 63 },
  "client-approval": { verify: 26, planted: 136 },
  "csv-time-import": { verify: 67, planted: 254 },
  "data-feeds": { verify: 20, planted: 138 },
  e2e: { verify: 15, planted: 0 },
  "long-entry-flag": { verify: 16, planted: 31 },
  "migration-kit": { verify: 44, planted: 170 },
  "required-fields-audit": { verify: 11, planted: 21 },
  "required-fields-audit-pg": { verify: 15, planted: 32 },
  "retainer-pace": { verify: 35, planted: 59 },
  "short-entries": { verify: 16, planted: 13 },
  "time-ledger": { verify: 16, planted: 154 },
  "weekly-report": { verify: 43, planted: 235 },
  "workspace-doctor": { verify: 30, planted: 170 },
};
const usual = { verify: 30, planted: 120 };
const plantedStep = /^npm run planted(?: |$)/;

const [mode, share = "", option] = process.argv.slice(2);
const [part, parts] = share.split("/").map(Number);
if (
  !Object.hasOwn(usual, mode ?? "") ||
  !(part >= 1 && part <= parts) ||
  ![undefined, "--list"].includes(option)
) {
  console.error(
    "Usage: node scripts/verify-examples.mjs verify|planted <part>/<parts> [--list]",
  );
  process.exit(2);
}

const examples = readdirSync("examples")
  .filter((name) => existsSync(join("examples", name, "package.json")))
  .map((name) => {
    const file = join("examples", name, "package.json");
    const script = JSON.parse(readFileSync(file, "utf8")).scripts?.verify;
    if (!script) throw new Error(`${file} has no verify script.`);
    const steps = script.split(" && ");
    const checks = steps.filter((step) => !plantedStep.test(step));
    const command = {
      verify: checks.join(" && "),
      planted: checks.length < steps.length ? "npm run planted" : undefined,
    }[mode];
    return { name, command };
  })
  .filter(({ command }) => command);
const mine = divide(
  examples,
  parts,
  ({ name }) => (seconds[name] ?? usual)[mode],
  ({ name }) => name,
)[part - 1];

/** Run the command in the example's folder. Returns what is wrong, or undefined. */
async function problemOf({ name, command }) {
  const child = spawn(command, {
    cwd: join("examples", name),
    shell: true,
    stdio: ["ignore", "pipe", "inherit"],
  });
  const ended = new Promise((done, failed) => {
    child.once("error", failed);
    child.once("close", (code, signal) => done(signal ?? code));
  });
  const warnings = [];
  for await (const line of createInterface({ input: child.stdout })) {
    console.log(line);
    if (line.startsWith("warning E_PLANTED")) warnings.push(line);
  }
  const code = await ended;
  if (code !== 0) return `${command} ended with ${code}.`;
  if (warnings.length)
    return `Its tests miss planted bugs:\n${warnings.join("\n")}`;
}

if (option === "--list")
  console.log(mine.map(({ name }) => name + "\n").join(""));
else {
  if (!mine.length) console.log(`No example of this part has a ${mode} step.`);
  const times = [];
  const problems = [];
  for (const example of mine) {
    console.log(`\n${example.name}: ${example.command}`);
    const started = Date.now();
    const problem = await problemOf(example);
    if (problem) problems.push(`${example.name}: ${problem}`);
    times.push(
      `${example.name} ${Math.round((Date.now() - started) / 1000)} s`,
    );
  }
  if (times.length) console.log(`\nTimes: ${times.join(", ")}`);
  if (problems.length) console.error(`\n${problems.join("\n")}`);
  process.exitCode = problems.length ? 1 : 0;
}
