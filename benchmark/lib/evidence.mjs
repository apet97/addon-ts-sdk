// What stays of a run when its folders are gone: the source of the project, how its own `npm run verify` ended, and what
// the twin refused to answer.
import {
  appendFileSync,
  cpSync,
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
} from "node:fs";
import { basename, join, relative } from "node:path";

/** Packages, built files and Git's own folder, at any depth. */
const LEFT_OUT = [
  "node_modules",
  "dist",
  "build",
  "coverage",
  ".git",
  ".wrangler",
];
/** What the runner put into the folder: the documentation of a raw run and the skill of a platform run. */
const GIVEN = [
  "docs/marketplace",
  "docs/clockify.openapi.json",
  ".claude/skills/build-clockify-addon",
];

/** Copy a run's folder without what the runner gave it and what can be built again. */
export function keepSource(from, to) {
  cpSync(from, to, {
    recursive: true,
    verbatimSymlinks: true,
    filter(path) {
      if (
        LEFT_OUT.includes(basename(path)) ||
        GIVEN.includes(relative(from, path))
      )
        return false;
      // A socket or a pipe that a server left cannot be copied.
      const entry = lstatSync(path);
      return entry.isFile() || entry.isDirectory() || entry.isSymbolicLink();
    },
  });
}

/** The projects with a `verify` script: the run's folder itself and the folders directly in it. */
function projectsIn(root) {
  const folders = readdirSync(root, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() &&
        !entry.name.startsWith(".") &&
        entry.name !== "node_modules",
    )
    .map((entry) => entry.name);
  return [".", ...folders].filter((folder) => {
    try {
      return Boolean(
        JSON.parse(readFileSync(join(root, folder, "package.json"), "utf8"))
          .scripts?.verify,
      );
    } catch {
      return false; // No package.json, or one that npm cannot read either.
    }
  });
}

/**
 * Run `npm run verify` of each project in a run's folder and say how it ended. `run(command, folder)` is the runner's own,
 * in the sandbox of the run and with a time limit. The whole output goes to `logFile`.
 */
export async function ownVerify(root, run, logFile) {
  const results = [];
  for (const project of projectsIn(root)) {
    const { code, timedOut, ms, stdout } = await run(
      "npm run verify --loglevel=notice 2>&1",
      join(root, project),
    );
    appendFileSync(
      logFile,
      `--- npm run verify in ${project} ---\n${stdout}\n`,
    );
    // At this log level npm prints two lines before each script: its name, and the command that it runs.
    const [, script, command] =
      [...stdout.matchAll(/^> (.+)\n> (.+)$/gm)].at(-1) ?? [];
    results.push({
      project,
      exitCode: code,
      timedOut,
      ms,
      lastScript: script?.split(" ").at(-1) ?? null,
      lastStep: command ?? null,
    });
  }
  return results;
}

/** What the twin refused with 501 `emulator_unknown` while it graded, each question once. The testkit writes the file. */
export function emulatorGaps(file) {
  if (!existsSync(file)) return [];
  const gaps = new Map();
  for (const line of readFileSync(file, "utf8").split("\n").filter(Boolean)) {
    const gap = JSON.parse(line);
    const question = JSON.stringify([gap.operation, gap.parameter, gap.reason]);
    if (!gaps.has(question)) gaps.set(question, gap);
  }
  return [...gaps.values()];
}
