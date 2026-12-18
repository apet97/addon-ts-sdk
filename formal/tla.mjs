import { createHash } from "node:crypto";
import { readFile, writeFile, mkdtemp, rm, copyFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const sha = "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88";
const jar = join(homedir(), ".cache/tla2tools/v1.7.4/tla2tools.jar");
const modelHangGuardMs = 180_000;
const models = {
  ClockifyWebhookIdempotency: [
    "UniqueOwner",
    "LiveOwnerPreserved",
    "CompletionRetained",
    "CompletionOwner",
    "ClaimResult",
  ],
  ClockifyJobs: [
    "LeaseExclusion",
    "JobOwnerPreserved",
    "JobRevisionCAS",
    "FencedWrites",
    "NoRowReplay",
    "StaleRepairOnly",
    "DeletionCascades",
    "GenerationIsolation",
    "DeadlineTakeover",
    "DeadlineRepair",
    "NoLapsedRenewal",
  ],
};

async function explore(cwd, model, config) {
  try {
    const { stdout } = await promisify(execFile)(
      "/usr/bin/java",
      [
        "-XX:+UseParallelGC",
        "-Djava.io.tmpdir=" + cwd,
        "-cp",
        jar,
        "tlc2.TLC",
        ...(model === "ClockifyWebhookIdempotency" ? ["-dfid", "20"] : []),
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
      { cwd, timeout: modelHangGuardMs },
    );
    if (!stdout.includes("No error has been found")) throw Error(stdout);
    const counts = stdout.match(
      /^([\d,]+) states generated, ([\d,]+) distinct states found(?:, 0 states left on queue)?\.$/m,
    );
    if (!counts) throw Error("Missing final TLC exploration statistics");
    const [generated, distinct] = counts
      .slice(1)
      .map((n) => Number(n.replaceAll(",", "")));
    if (!distinct || generated < distinct)
      throw Error("Invalid TLC exploration statistics");
    const depth = stdout.match(
      /depth of the complete state graph search is (\d+)\./,
    );
    return {
      counts: {
        generated,
        distinct,
        ...(depth && { depth: Number(depth[1]) }),
      },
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
    const trace = [
      ...log.matchAll(
        /^State \d+: *([^\n]*)\n((?:\/\\ [^\n]+\n(?: +[^\n]+\n)*)+)/gm,
      ),
    ];
    const states = trace.map((m) => m[2].trim());
    if (!states.length)
      throw Error("Missing TLC counterexample: " + log, { cause: error });
    const steps =
      model === "ClockifyWebhookIdempotency"
        ? describe(states)
        : trace.map((m) => m[1].split(" line ")[0].replace(/[<>]/g, ""));
    return { violation: violation[1], states, steps };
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
  for (const [model, invariants] of Object.entries(models)) {
    const config = await readFile(
      new URL("./" + model + ".cfg", import.meta.url),
      "utf8",
    );
    if (config.match(declaration)?.[1] !== invariants.join(" "))
      throw Error(model + " coverage list and config disagree");
    const expected = model === "ClockifyJobs" ? 2 : 1;
    if (Number(config.match(leaseDuration)?.[1]) !== expected)
      throw Error(model + " must exercise a lease of " + expected + " ticks");
    const outcome = await checkModel(r, model, invariants, config, model);
    if (outcome) return outcome;
    if (model === "ClockifyJobs") {
      const short = config.replace(leaseDuration, "  LeaseMs = 1");
      const extra = await checkModel(
        r,
        model,
        invariants,
        short,
        "ClockifyJobsLease1",
      );
      if (extra) return extra;
    }
  }
}

const leaseDuration = /^[ \t]*LeaseMs = (\d+)$/m;
const declaration = /^INVARIANTS ([^\n]+)$/m;

async function checkModel(r, model, invariants, config, label) {
  const cwd = await mkdtemp(join(tmpdir(), "clockify-tlc-"));
  try {
    await copyFile(
      new URL("./" + model + ".tla", import.meta.url),
      join(cwd, model + ".tla"),
    );
    await writeFile(join(cwd, model + ".cfg"), config);
    const result = await explore(cwd, model, model + ".cfg");
    if (result.blocked) return { status: "blocked", reason: result.blocked };
    if (result.counts) {
      r.bounds[label] = {
        ...result.counts,
        leaseMs: Number(config.match(leaseDuration)[1]),
        invariants: invariants.length,
      };
      for (const name of invariants) r.observe(name);
      return;
    }
    if (!invariants.includes(result.violation))
      throw Error("Unexpected TLC violation");
    r.equal(
      result.violation,
      [label, ...result.steps],
      result.states,
      "invariant holds",
    );
    for (const name of invariants) {
      if (name === result.violation) continue;
      await writeFile(
        join(cwd, "one.cfg"),
        config.replace(declaration, "INVARIANT " + name),
      );
      const single = await explore(cwd, model, "one.cfg");
      if (single.counts) r.observe(name);
      else if (single.violation === name)
        r.equal(
          name,
          [label, ...single.steps],
          single.states,
          "invariant holds",
        );
      else throw Error("TLC did not evaluate " + name);
    }
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}
