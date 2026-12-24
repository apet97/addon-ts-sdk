#!/usr/bin/env node
// verify:full — the pre-push suite, run as stages of concurrent lanes.
//
// Every command here is an existing npm script; this file only orders them.
// Lanes in one stage do not write what another lane of the stage reads: the
// paired client and the SDK build happen in the first stage. Some tests write
// temporary folders into addon-sdk/, which the lint and the format check read,
// so these two run after the tests.
//
// `--only <lane,...>` runs a subset; `--list` prints the plan.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const LOGS = join(ROOT, "node_modules/.cache/verify-full");
const sh = (command) => ({ cmd: "sh", args: ["-c", command] });

// ---- repository configuration -------------------------------------------
const STAGES = [
  {
    "pair+build": sh(
      "(npm run pair:check || npm run pair:build) && npm run build",
    ),
  },
  {
    tests: sh("npm test"),
    "type-check": sh("npm run type-check"),
    "verify:generated": sh("npm run verify:generated"),
    "verify:docs": sh("npm run verify:docs"),
    "docs:agents:check": sh("npm run docs:agents:check"),
    "verify:formal": sh("npm run verify:formal"),
    "proofs:check": sh("npm run proofs:check"),
  },
  {
    "harness:test": sh("npm run harness:test"),
    "live-smoke:test": sh("npm run live-smoke:test"),
    "pair:test": sh("npm run pair:test"),
    "ship:test": sh("npm run ship:test"),
    "bench:agents:test": sh("npm run bench:agents:test"),
    lint: sh("npm run lint"),
    "format:check": sh("npm run format:check"),
    "verify:public-api": sh("npm run verify:public-api"),
  },
];
// --------------------------------------------------------------------------

const argv = process.argv.slice(2);
const only = argv.includes("--only")
  ? new Set(argv[argv.indexOf("--only") + 1].split(","))
  : null;
if (argv.includes("--list")) {
  STAGES.forEach((stage, i) => {
    for (const [name, { args }] of Object.entries(stage))
      console.log(`stage ${i + 1}  ${name}: ${args.at(-1)}`);
  });
  process.exit(0);
}

function trackedState() {
  const r = spawnSync("git", ["diff", "--binary", "HEAD"], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 1 << 30,
  });
  return createHash("sha256").update(r.stdout).digest("hex");
}

function lane(name, { cmd, args }) {
  return new Promise((done) => {
    const started = Date.now();
    const log = join(LOGS, name.replace(/[^\w.-]+/g, "_") + ".log");
    const chunks = [];
    const child = spawn(cmd, args, {
      cwd: ROOT,
      env: {
        ...process.env,
        VERIFY_BUILD_CACHE: "1",
        CLOCKIFY_API_KEY: "",
        CLOCKIFY_WORKSPACE_ID: "",
        CLOCKIFY_ADDON_TOKEN: "",
        // Any FORCE_COLOR, also "0", makes TypeScript colour its output, and tests compare that text.
        NO_COLOR: "1",
        FORCE_COLOR: undefined,
      },
    });
    child.stdout.on("data", (d) => chunks.push(d));
    child.stderr.on("data", (d) => chunks.push(d));
    child.on("close", (code) => {
      const out = Buffer.concat(chunks).toString();
      writeFileSync(log, out);
      const seconds = (Date.now() - started) / 1000;
      console.log(
        `${code === 0 ? "ok  " : "FAIL"} ${name} (${seconds.toFixed(1)}s)${code === 0 ? "" : "  log: " + log}`,
      );
      if (code !== 0) console.log(out.split("\n").slice(-40).join("\n"));
      done({ name, code, seconds });
    });
  });
}

rmSync(LOGS, { recursive: true, force: true });
mkdirSync(LOGS, { recursive: true });
const started = Date.now(),
  before = trackedState();
const failed = [];
for (const [i, stage] of STAGES.entries()) {
  const lanes = Object.entries(stage).filter(
    ([name]) => !only || only.has(name),
  );
  if (!lanes.length) continue;
  console.log(
    `verify:full stage ${i + 1}: ${lanes.map(([n]) => n).join(", ")}`,
  );
  const results = await Promise.all(
    lanes.map(([name, command]) => lane(name, command)),
  );
  failed.push(...results.filter((r) => r.code !== 0).map((r) => r.name));
  if (i === 0 && failed.length) break;
}
if (trackedState() !== before) {
  console.log(
    "verify:full: the run changed tracked files (git diff HEAD differs)",
  );
  failed.push("tracked files");
}
console.log(
  `verify:full: ${failed.length ? "FAILED: " + failed.join(", ") : "OK"} in ${((Date.now() - started) / 1000).toFixed(1)}s (logs: ${LOGS})`,
);
process.exit(failed.length ? 1 : 0);
