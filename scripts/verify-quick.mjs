#!/usr/bin/env node
// verify:quick — run only what the changed files can affect.
//
// Changed files: the working tree against HEAD plus untracked files, or
// `--base <ref>` for everything since <ref>, or explicit paths after `--`.
// For each changed file it finds every test that imports it, directly or
// through other files (a regex import graph over the tracked sources, so
// relative imports and `new URL("…", import.meta.url)` count; imports of a
// built package such as `@apet97/clockify115-sdk` or an example's import of
// the SDK package do not),
// runs those tests with their package's runner, type-checks each touched
// package incrementally, and runs the cheap checks the changed paths select.
//
// It is the edit loop, not the push gate: `npm run verify:full` stays the
// pre-push check. `--dry-run` prints the plan without running it.
import { spawnSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, posix, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CACHE = join(ROOT, "node_modules/.cache/verify-quick");
const BIN = (name) => join(ROOT, "node_modules/.bin", name);
// On a busy machine: VERIFY_MAX_WORKERS=<n> caps the test workers, and
// --serial runs one step at a time.
const MAX = Number(process.env.VERIFY_MAX_WORKERS) || 0;
const WORKERS = {
  vitest: MAX ? [`--maxWorkers=${MAX}`] : [],
  node: MAX ? [`--test-concurrency=${MAX}`] : [],
};

// ---- repository configuration -------------------------------------------
const tsc = (pkg, project) => ({
  label: `type-check ${pkg}${project ? "/" + project : ""}`,
  cwd: pkg,
  cmd: BIN("tsc"),
  args: [
    ...(project ? ["-p", project] : []),
    "--noEmit",
    "--incremental",
    "--tsBuildInfoFile",
    join(
      CACHE,
      `${pkg.replace(/\//g, "_")}-${(project ?? "tsconfig").replace(/[^\w]/g, "_")}.tsbuildinfo`,
    ),
  ],
});
const examples = existsSync(join(ROOT, "examples"))
  ? readdirSync(join(ROOT, "examples")).filter((d) =>
      existsSync(join(ROOT, "examples", d, "package.json")),
    )
  : [];
const UNITS = [
  {
    name: "addon-sdk",
    owns: (f) => f.startsWith("addon-sdk/"),
    // *.built.test.ts import dist/: they run in verify:full after a build.
    isTest: (f) =>
      /^addon-sdk\/tests\/.*\.test\.ts$/.test(f) &&
      !f.endsWith(".built.test.ts"),
    run: (tests) => ({
      label: `vitest addon-sdk (${tests.length} files)`,
      cwd: "addon-sdk",
      cmd: BIN("vitest"),
      args: [
        "run",
        "--reporter=dot",
        ...WORKERS.vitest,
        ...tests.map((t) => relative("addon-sdk", t)),
      ],
    }),
    typecheck: [
      tsc("addon-sdk", "tsconfig.typecheck.json"),
      tsc("addon-sdk", "tsconfig.tests.json"),
    ],
  },
  ...examples.map((name) => {
    const dir = "examples/" + name;
    return {
      name: dir,
      owns: (f) => f.startsWith(dir + "/"),
      isTest: (f) => f.startsWith(dir + "/tests/") && /\.test\.ts$/.test(f),
      run: (tests) => ({
        label: `tsx --test ${dir} (${tests.length} files)`,
        cwd: dir,
        cmd: BIN("tsx"),
        args: [
          "--test",
          "--test-concurrency=1",
          "--test-reporter=spec",
          ...tests.map((t) => relative(dir, t)),
        ],
      }),
      // An example resolves the SDK through its built dist/; without a build only its tests run.
      typecheck: existsSync(join(ROOT, "addon-sdk/dist")) ? [tsc(dir)] : [],
    };
  }),
  {
    name: "scripts",
    owns: () => true,
    isTest: (f) => /^(scripts|benchmark\/lib)\/.*\.test\.(mjs|ts)$/.test(f),
    run: (tests) => nodeTest("scripts", tests),
    typecheck: [],
  },
];
const SPEC_INPUTS = (f) =>
  /^(addon-sdk\/src\/|examples\/[^/]+\/(src|tests)\/|create-clockify-addon\/(src\/|shapes\/|addon\.spec\.schema\.json)|scripts\/(agent-(docs|recipes)\.mjs$|recipes\/))/.test(
    f,
  );
// Cheap checks selected by path. Each runs at most once.
const CHECKS = [
  {
    when: (f) =>
      /\.md$/.test(f) || f === "llms.txt" || f === "scripts/verify-docs.mjs",
    label: "verify:docs",
    cmd: "node",
    args: ["scripts/verify-docs.mjs"],
  },
  {
    when: SPEC_INPUTS,
    label: "docs:agents:check",
    cmd: "node",
    args: ["scripts/agent-docs.mjs", "--check"],
  },
  {
    when: (f) =>
      /^addon-sdk\/(schemas\/|scripts\/(generate|verify-generated|verify-schema|generate-behavior))/.test(
        f,
      ) || f.startsWith("addon-sdk/src/clockify/generated/"),
    label: "verify:generated",
    cmd: "npm",
    args: ["run", "--silent", "verify:generated"],
  },
  {
    when: (f) => f === "scripts/proofs.mjs" || f === "package.json",
    label: "proofs:check",
    cmd: "npm",
    args: ["run", "--silent", "proofs:check"],
  },
];
function nodeTest(name, tests) {
  const tsx = tests.some(
    (t) =>
      t.endsWith(".ts") ||
      /from\s+["'][^"']+\.ts["']/.test(readFileSync(join(ROOT, t), "utf8")),
  );
  return {
    label: `node --test ${name} (${tests.length} files)`,
    cwd: ".",
    cmd: "node",
    args: [
      ...(tsx ? ["--import", "tsx"] : []),
      "--test",
      "--test-reporter=spec",
      ...WORKERS.node,
      ...tests,
    ],
  };
}
// --------------------------------------------------------------------------

const SOURCE = /\.(m|c)?(j|t)sx?$/;
const IGNORE = /(^|\/)(node_modules|dist|coverage|output)\//;
const git = (...args) => {
  const r = spawnSync("git", args, {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 1 << 28,
  });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.split("\n").filter(Boolean);
};

function changedFiles(argv) {
  const sep = argv.indexOf("--");
  if (sep >= 0 && argv.length > sep + 1)
    return argv.slice(sep + 1).map((f) => relative(ROOT, resolve(f)));
  const base = argv.includes("--base")
    ? argv[argv.indexOf("--base") + 1]
    : "HEAD";
  return [
    ...new Set([
      ...git("diff", "--name-only", base),
      ...git("ls-files", "--others", "--exclude-standard"),
    ]),
  ];
}

// Reverse import graph: file -> files that import it.
function importers() {
  const all = git(
    "ls-files",
    "--cached",
    "--others",
    "--exclude-standard",
  ).filter((f) => !IGNORE.test(f));
  const files = all.filter((f) => SOURCE.test(f));
  const known = new Set(all);
  const resolveSpec = (from, spec) => {
    if (!spec.startsWith(".")) return null;
    const base = posix.normalize(posix.join(posix.dirname(from), spec));
    const stem = base.replace(/\.(m|c)?js$/, "");
    for (const c of [
      base,
      stem + ".ts",
      stem + ".mts",
      stem + ".tsx",
      base + ".ts",
      base + ".mjs",
      base + ".js",
      base + "/index.ts",
      base + "/index.mjs",
      base + "/index.js",
    ])
      if (known.has(c)) return c;
    return null;
  };
  const rev = new Map();
  const pattern =
    /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*|new URL\(\s*)["'`]([^"'`\n]+)["'`]/g;
  for (const f of files) {
    let text;
    try {
      text = readFileSync(join(ROOT, f), "utf8");
    } catch {
      continue;
    }
    for (const m of text.matchAll(pattern)) {
      const target = resolveSpec(f, m[1]);
      if (!target || target === f) continue;
      if (!rev.has(target)) rev.set(target, new Set());
      rev.get(target).add(f);
    }
  }
  return rev;
}

// Breadth-first over importers. A file imported by more than BARREL files
// (an index or a shared harness) would make nearly every test an importer,
// so the walk does not continue through it unless it changed itself or
// --deep is given; the tests beyond it are counted and left to verify:full.
// A test that names a changed file by its repository path, or by its file
// name from the same folder (it spawns or reads it), is selected too, as is a `<name>.test.*` or `<name>.<kind>.test.*` in the same top-level
// folder as a changed `<name>.*`.
const BARREL = 25;
function affectedTests(changed, rev, deep) {
  const start = new Set(changed),
    near = new Set(changed),
    far = new Set(),
    queue = [...changed];
  while (queue.length) {
    const f = queue.shift(),
      by = rev.get(f) ?? new Set();
    const into = deep || start.has(f) || by.size <= BARREL ? near : far;
    for (const g of by)
      if (!near.has(g) && !far.has(g)) {
        into.add(g);
        if (into === near) queue.push(g);
      }
  }
  const tracked = git("ls-files", "--cached", "--others", "--exclude-standard");
  for (const f of changed) {
    const stem = posix.basename(f).replace(/\.(m|c)?(j|t)sx?$/, ""),
      top = f.split("/")[0];
    for (const t of tracked) {
      const base = posix.basename(t);
      if (
        t.split("/")[0] === top &&
        base.startsWith(stem + ".") &&
        /\.test\.(m|c)?(j|t)s$/.test(base)
      )
        near.add(t);
    }
    const name = posix.basename(f);
    if (/^index\./.test(name) || !SOURCE.test(name)) continue;
    for (const t of tracked) {
      if (!/\.test\.(m|c)?(j|t)s$/.test(t) || near.has(t) || IGNORE.test(t))
        continue;
      const text = readFileSync(join(ROOT, t), "utf8");
      if (
        text.includes(f) ||
        (posix.dirname(t) === posix.dirname(f) && text.includes(name))
      )
        near.add(t);
    }
  }
  const live = (set) => [...set].filter((f) => existsSync(join(ROOT, f)));
  return { near: live(near), far: live(far).filter((f) => !near.has(f)) };
}

function plan(changed, deep) {
  const rev = importers();
  const { near: reach, far } = affectedTests(changed, rev, deep);
  const farTests = far.filter((f) => UNITS.some((u) => u.isTest(f)));
  if (farTests.length)
    console.log(
      `verify:quick: ${farTests.length} more test file(s) reach the change only through a widely imported file; --deep runs them, verify:full always does`,
    );
  const steps = [],
    touched = new Set();
  for (const unit of UNITS) {
    const tests = reach.filter(
      (f) =>
        unit.isTest(f) &&
        !UNITS.slice(0, UNITS.indexOf(unit)).some((u) => u.isTest(f)),
    );
    if (tests.length) steps.push({ ...unit.run(tests.sort()), kind: "test" });
  }
  for (const f of changed) {
    const unit = UNITS.find((u) => u.name !== "scripts" && u.owns(f));
    if (unit && /\.(m|c)?tsx?$|\.mjs$/.test(f)) touched.add(unit);
  }
  for (const unit of touched)
    for (const t of unit.typecheck) steps.push({ ...t, kind: "type-check" });
  for (const check of CHECKS)
    if (changed.some(check.when))
      steps.push({
        label: check.label,
        cwd: ".",
        cmd: check.cmd,
        args: check.args,
        kind: "check",
      });
  return steps;
}

function runStep(step) {
  return new Promise((done) => {
    const started = Date.now();
    const child = spawn(step.cmd, step.args, {
      cwd: join(ROOT, step.cwd),
      env: {
        ...process.env,
        CLOCKIFY_API_KEY: "",
        CLOCKIFY_WORKSPACE_ID: "",
        // Any FORCE_COLOR, also "0", makes TypeScript colour its output, and tests compare that text.
        NO_COLOR: "1",
        FORCE_COLOR: undefined,
      },
    });
    let out = "";
    child.stdout.on("data", (d) => {
      out += d;
    });
    child.stderr.on("data", (d) => {
      out += d;
    });
    child.on("close", (code) =>
      done({ step, code, out, seconds: (Date.now() - started) / 1000 }),
    );
  });
}

const argv = process.argv.slice(2);
const started = Date.now();
const changed = changedFiles(argv).filter((f) => !IGNORE.test(f));
if (!changed.length) {
  console.log("verify:quick: no changed files");
  process.exit(0);
}
const steps = plan(changed, argv.includes("--deep"));
console.log(
  `verify:quick: ${changed.length} changed file(s): ${changed.slice(0, 8).join(", ")}${changed.length > 8 ? ", …" : ""}`,
);
for (const s of steps)
  console.log(
    `  - ${s.label}${
      s.kind === "test"
        ? ": " +
          s.args
            .filter((a) => /test/.test(a) && !a.startsWith("-"))
            .slice(0, 6)
            .join(" ")
        : ""
    }`,
  );
if (!steps.length)
  console.log(
    "  (nothing selected: no test imports these files and no check covers them)",
  );
if (argv.includes("--dry-run")) process.exit(0);
mkdirSync(CACHE, { recursive: true });
// Tests and type-checks run concurrently unless --serial; vitest and node --test parallelise inside.
const results = [];
if (argv.includes("--serial"))
  for (const step of steps) results.push(await runStep(step));
else results.push(...(await Promise.all(steps.map(runStep))));
let failed = 0;
for (const r of results) {
  const ok = r.code === 0;
  if (!ok) failed++;
  console.log(
    `${ok ? "ok  " : "FAIL"} ${r.step.label} (${r.seconds.toFixed(1)}s)`,
  );
  if (!ok) console.log(r.out.split("\n").slice(-60).join("\n"));
}
console.log(
  `verify:quick: ${failed ? failed + " failed" : "OK"} in ${((Date.now() - started) / 1000).toFixed(1)}s`,
);
process.exit(failed ? 1 : 0);
