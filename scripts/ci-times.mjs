// Usage: node scripts/ci-times.mjs <run> [<run> ...]
// Writes scripts/ci-times.json from the logs of CI runs: how many seconds each test file took, and each example and shape
// with its planted bugs. The jobs divide and order their work by these times. A file of the creator tests shows its CPU
// time (addon-sdk/tests/cpu-time.setup.ts), and the table gets that. One runner can be half as fast as another, so give more
// than one run, the newest last. The table gets the mean.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

/** A test file that takes less needs no entry: many of them fit into each part. */
const shortest = 10;
const table = new URL("./ci-times.json", import.meta.url);
const runs = process.argv.slice(2);
if (!runs.length || !runs.every((run) => /^\d+$/.test(run))) {
  console.error("Usage: node scripts/ci-times.mjs <run> [<run> ...]");
  process.exit(2);
}

const measured = { tests: new Map(), projects: new Map(), cpu: new Map() };
const add = (kind, name, seconds) =>
  measured[kind].set(name, [...(measured[kind].get(name) ?? []), seconds]);
const folderOf = (name) => name.split(" ")[0];
/** The names of an example and of its pieces in the last run that showed it. */
const division = new Map();
for (const run of runs) {
  const projects = [];
  // It gives the logs of a run that has ended, and otherwise says why it gives none.
  const { status, stdout: log } = spawnSync(
    "gh",
    ["run", "view", run, "--log"],
    {
      encoding: "utf8",
      maxBuffer: 2 ** 30,
      stdio: ["ignore", "pipe", "inherit"],
    },
  );
  if (status !== 0) process.exit(1);
  for (const coloured of log.split("\n")) {
    // eslint-disable-next-line no-control-regex -- Vitest colours its output.
    const line = coloured.replace(/\x1b\[[0-9;]*m/g, "");
    const [, file, tests, ms] =
      /\stests\/(\S+)\.test\.ts \(([^)]*)\) (\d+)ms/.exec(line) ?? [];
    if (file) add("tests", file, ms / 1000);
    const [, busy, used] =
      /\sCPU time of tests\/(\S+)\.test\.ts: (\d+) s/.exec(line) ?? [];
    if (busy) add("cpu", busy, Number(used));
    if (tests?.includes("failed"))
      console.log(`${file} failed in run ${run}: its time can be wrong.`);
    const [, list = ""] = /^verify:examples:\d.* Times: (.*)/.exec(line) ?? [];
    for (const [, name, seconds] of list.matchAll(/([^,]+) (\d+) s(?:, |$)/g))
      projects.push([name, Number(seconds)]);
  }
  // An example in pieces has only its checks under its own name. With another number of pieces, its earlier times are of other work.
  for (const [folder, own] of Map.groupBy(projects, ([name]) =>
    folderOf(name),
  )) {
    const names = own.map(([name]) => name).sort();
    if (String(names) !== String(division.get(folder)))
      for (const name of [...measured.projects.keys()])
        if (folderOf(name) === folder) measured.projects.delete(name);
    division.set(folder, names);
    for (const [name, seconds] of own) add("projects", name, seconds);
  }
}

const { cpu, ...kinds } = measured;
for (const [name, list] of cpu) kinds.tests.set(name, list);
const mean = (list) =>
  Math.round(list.reduce((sum, one) => sum + one, 0) / list.length);
const times = Object.fromEntries(
  Object.entries(kinds).map(([kind, names]) => [
    kind,
    Object.fromEntries(
      [...names]
        .map(([name, list]) => [name, mean(list)])
        .filter(([, seconds]) => kind !== "tests" || seconds >= shortest)
        .sort(([one], [other]) => (one < other ? -1 : 1)),
    ),
  ]),
);
const [missing] = Object.keys(times).filter(
  (kind) => !Object.keys(times[kind]).length,
);
if (missing) {
  console.error(`These runs show no times for ${missing}. The table stays.`);
  process.exit(1);
}
const before = JSON.parse(readFileSync(table, "utf8"));
const gone = Object.keys(times).flatMap((kind) =>
  Object.keys(before[kind]).filter((name) => !times[kind][name]),
);
if (gone.length) console.log(`The table no longer has ${gone.join(", ")}.`);
writeFileSync(table, JSON.stringify(times, null, 2) + "\n");
