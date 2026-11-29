import { createHash } from "node:crypto";
import { readFile, writeFile, mkdtemp, rm, copyFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const sha = "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88";
const jar = join(homedir(), ".cache/tla2tools/v1.7.4/tla2tools.jar");
const model = "ClockifyWebhookIdempotency";
const invariants = [
  "UniqueOwner",
  "LiveOwnerPreserved",
  "CompletionRetained",
  "CompletionOwner",
  "ClaimResult",
];

async function explore(cwd, config) {
  try {
    const { stdout } = await promisify(execFile)(
      "/usr/bin/java",
      [
        "-XX:+UseParallelGC",
        "-cp",
        jar,
        "tlc2.TLC",
        "-dfid",
        "20",
        "-fp",
        "0",
        "-seed",
        "1",
        "-workers",
        "1",
        "-config",
        config,
        model,
      ],
      { cwd, timeout: 30000 },
    );
    if (!stdout.includes("No error has been found")) throw Error(stdout);
    const counts = stdout.match(
      /^([\d,]+) states generated, ([\d,]+) distinct states found\.$/m,
    );
    if (!counts) throw Error("Missing final TLC exploration statistics");
    return {
      counts: counts.slice(1).map((n) => Number(n.replaceAll(",", ""))),
    };
  } catch (error) {
    const log = [error.stdout, error.stderr].filter(Boolean).join("\n");
    const violation = log.match(/Invariant (\w+) is violated/);
    if (!violation) {
      if (error.code === "ENOENT")
        return {
          blocked: "Install Java at /usr/bin/java to launch pinned TLC.",
        };
      throw Error(log || error.message, { cause: error });
    }
    const states = [
      ...log.matchAll(/^State \d+:\s*\n((?:\/\\ [^\n]+\n)+)/gm),
    ].map((m) => m[1].trim());
    if (!states.length)
      throw Error("Missing TLC counterexample: " + log, { cause: error });
    return { violation: violation[1], states };
  }
}

function describe(states) {
  const descriptions = {
    work: "claims lease",
    in_progress: "observes work in progress",
    completed: "observes retained completion",
    complete: "finishes work OK",
    release: "enters release cleanup",
    ok: "completes lease",
    finished: "releases or finishes stale cleanup",
  };
  let lastClock = "0",
    lastPhases = {};
  return states.map((state, i) => {
    const clock = state.match(/now = (\d+)/)[1];
    const phases = Object.fromEntries(
      [
        ...state
          .match(/phase = \[([^\]]+)\]/)[1]
          .matchAll(/(\w+) \|-> "(\w+)"/g),
      ].map((m) => m.slice(1)),
    );
    const worker = Object.keys(phases).find((w) => phases[w] !== lastPhases[w]);
    const step =
      i === 0
        ? "empty store"
        : clock !== lastClock
          ? "tick to " + clock
          : worker + " " + descriptions[phases[worker]];
    lastClock = clock;
    lastPhases = phases;
    return step;
  });
}

export async function run(r) {
  let contents;
  try {
    contents = await readFile(jar);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return {
      status: "blocked",
      reason:
        "Install Java and download https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar to " +
        jar +
        ". Verify SHA-256 " +
        sha +
        " before running.",
    };
  }
  if (createHash("sha256").update(contents).digest("hex") !== sha)
    throw Error("TLC jar checksum mismatch. Expected " + sha);
  const cwd = await mkdtemp(join(tmpdir(), "clockify-tlc-"));
  try {
    await copyFile(
      new URL("./" + model + ".tla", import.meta.url),
      join(cwd, model + ".tla"),
    );
    const config = await readFile(
      new URL("./" + model + ".cfg", import.meta.url),
      "utf8",
    );
    const declaration = /^INVARIANTS ([^\n]+)$/m;
    if (config.match(declaration)?.[1] !== invariants.join(" "))
      throw Error("TLC coverage list and config disagree");
    await writeFile(join(cwd, model + ".cfg"), config);
    const result = await explore(cwd, model + ".cfg");
    if (result.blocked) return { status: "blocked", reason: result.blocked };
    if (result.counts) {
      [r.bounds["generated states"], r.bounds["distinct states"]] =
        result.counts;
      for (const name of invariants) r.equal(name, [], true, true);
      return;
    }
    for (const name of invariants) {
      await writeFile(
        join(cwd, "one.cfg"),
        config.replace(declaration, "INVARIANT " + name),
      );
      const single = await explore(cwd, "one.cfg");
      if (single.counts) r.equal(name, [], true, true);
      else if (single.violation === name)
        r.equal(
          name,
          describe(single.states),
          single.states,
          "invariant holds",
        );
      else throw Error("TLC did not evaluate " + name);
    }
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}
