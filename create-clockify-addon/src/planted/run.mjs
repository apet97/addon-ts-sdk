import { spawn } from "node:child_process";
import { rmSync } from "node:fs";
import {
  copyFile,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { availableParallelism, tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { refuse } from "../schema.mjs";
import { helperBugs, helperBugTexts, zoneArgument } from "./helpers.mjs";
import { chooseSites, codeSites, plantSite, probeSites } from "./sites.mjs";

const CODE_BUGS = 20;
const MAX_WORKERS = 4;
/** A test that runs this much longer with the bug than without it does not end, and somebody notices that. */
const SLOWER = 5;
const GRACE_MS = 20_000;
const declaredFile = "tests/planted.json";
const runtimeFolder = "planted-by-the-kit";
const leftOut =
  /^(?:node_modules|dist|coverage|\.git|\.wrangler.*|\.planted-.*|\.workflow-invariants-.*|.*\.sqlite.*)$/;
const sourceFile = /\.[cm]?[jt]s$/;
const define = "@apet97/clockify-addon-sdk/define";

const slashes = (path) => path.split(sep).join("/");

async function filesIn(directory, folder) {
  const names = await readdir(join(directory, folder), {
    recursive: true,
    withFileTypes: true,
  }).catch((error) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  return names
    .filter((entry) => entry.isFile())
    .map((entry) =>
      slashes(relative(directory, join(entry.parentPath, entry.name))),
    )
    .sort();
}

/** The node flags of the project's test script, without the ones that choose and order the test files. */
function testFlags(script = "") {
  const words = script.split(/\s+/);
  if (words[0] !== "node") return ["--import", "tsx"];
  return words
    .slice(1)
    .filter(
      (word) => !/^--test(?:-|$)/.test(word) && !/^["']?tests\//.test(word),
    );
}

/** The bugs that the project lists itself: a place in src, its text and the text that plants the bug. */
async function declaredBugs(directory, sources) {
  let text;
  try {
    text = await readFile(join(directory, declaredFile), "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  const wrong = (reason) => refuse("E_PLANTED", declaredFile, reason);
  let list;
  try {
    list = JSON.parse(text);
  } catch (error) {
    wrong(error.message);
  }
  if (!Array.isArray(list)) wrong("Write a list of { bug, file, from, to }.");
  return list.map((entry, index) => {
    const { bug, file, from, to } = entry ?? {};
    if (
      ![bug, file, from].every((value) => typeof value === "string" && value) ||
      typeof to !== "string"
    )
      wrong(`Entry ${index} needs bug, file, from and to as text.`);
    const source = sources.get(file);
    if (source === undefined) wrong(`Entry ${index}: there is no ${file}.`);
    if (source.split(from).length !== 2)
      wrong(
        `Entry ${index} (${bug}): ${file} must contain the text of "from" exactly once.`,
      );
    const line = source.slice(0, source.indexOf(from)).split("\n").length;
    return {
      kind: "declared",
      places: [`${file}:${line}`],
      bug,
      check:
        "This add-on's tests/planted.json lists this bug because a check must notice it. Restore or write that check.",
      sources: new Map([[file, source.replace(from, () => to)]]),
    };
  });
}

/** Every use of a helper in the project's own code: which one, where, and whether it names a time zone. */
function helperUses(ts, directory, names) {
  const { options, fileNames } = ts.parseJsonConfigFileContent(
    ts.readConfigFile(join(directory, "tsconfig.json"), ts.sys.readFile).config,
    ts.sys,
    directory,
  );
  const program = ts.createProgram(
    fileNames.filter((name) =>
      slashes(relative(directory, name)).startsWith("src/"),
    ),
    options,
  );
  const checker = program.getTypeChecker();
  const inUtc = (call, name) => {
    const [index, property] = zoneArgument[name];
    const argument = call.arguments[index];
    if (!argument) return true;
    let type = checker.getTypeAtLocation(argument);
    if (property) {
      const member = type.getProperty(property);
      if (!member) return true;
      type = checker.getTypeOfSymbolAtLocation(member, argument);
    }
    return type.isStringLiteral() && type.value === "UTC";
  };
  const uses = new Map();
  for (const name of names) {
    const source = program.getSourceFile(join(directory, name));
    if (!source) continue;
    const local = new Map();
    for (const statement of source.statements) {
      const bindings =
        ts.isImportDeclaration(statement) &&
        statement.importClause?.namedBindings;
      if (!bindings || !ts.isNamedImports(bindings)) continue;
      const module = statement.moduleSpecifier.text;
      for (const element of bindings.elements) {
        const helper = (element.propertyName ?? element.name).text;
        if (helperBugs[module]?.[helper])
          local.set(element.name.text, { module, helper });
      }
    }
    const visit = (node) => {
      if (ts.isImportDeclaration(node)) return;
      const found =
        ts.isIdentifier(node) &&
        !(
          ts.isPropertyAccessExpression(node.parent) &&
          node.parent.name === node
        ) &&
        local.get(node.text);
      if (found) {
        const { module, helper } = found;
        const use = uses.get(helper) ?? {
          module,
          helper,
          places: [],
          zone: false,
        };
        const { line } = source.getLineAndCharacterOfPosition(
          node.getStart(source),
        );
        use.places.push(`${name}:${line + 1}`);
        const call =
          ts.isCallExpression(node.parent) && node.parent.expression === node;
        use.zone ||=
          !zoneArgument[helper] || !call || !inUtc(node.parent, helper);
        uses.set(helper, use);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return [...uses.values()];
}

/** The bugs in the kit's helpers that this add-on's code can meet. */
function platformBugs(uses, spec) {
  const bugs = uses.flatMap(({ module, helper, places, zone }) =>
    helperBugs[module][helper]
      .filter((bug) => bug !== "utc" || zone)
      .map((bug) => ({ helper, bug, places })),
  );
  const deletes = Object.entries(spec.webhooks ?? {})
    .filter(([, { events = [], event }]) =>
      [event, ...events].some((name) => name?.endsWith("_DELETED")),
    )
    .map(([id]) => `src/handlers/webhooks.${id}.ts`);
  if (deletes.length)
    bugs.push({ helper: "defineAddon", bug: "deletes", places: deletes });
  return bugs.map(({ helper, bug, places }) => {
    const { bug: does, check, needs } = helperBugTexts[bug];
    return {
      kind: "platform",
      places,
      bug: `${helper === "defineAddon" ? "The add-on" : helper} ${does}.`,
      check,
      needs,
      planted: { helper, bug },
      sources: new Map(),
    };
  });
}

function codeBug(site, text) {
  return {
    kind: "code",
    site: site.id,
    places: [`${site.file}:${site.line}`],
    bug:
      site.kind === "zero"
        ? `\`${site.original}\` is always 0.`
        : `\`${site.original}\` is \`${site.changed}\`.`,
    check:
      site.kind === "zero"
        ? "Compare the number with one that the test works out itself."
        : site.kind === "direction"
          ? "Compare the time or the period with one that the test works out itself."
          : "Test the value exactly on this limit.",
    sources: new Map([[site.file, plantSite(text, site)]]),
  };
}

/** The source with its imports of the kit's helpers taken from the runtime of the copy. */
function redirected(ts, file, text, modules) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const edits = [];
  const visit = (node) => {
    const specifier =
      ts.isImportDeclaration(node) || ts.isExportDeclaration(node)
        ? node.moduleSpecifier
        : ts.isCallExpression(node) &&
            node.expression.kind === ts.SyntaxKind.ImportKeyword
          ? node.arguments[0]
          : undefined;
    if (
      specifier &&
      ts.isStringLiteralLike(specifier) &&
      modules.has(specifier.text)
    )
      edits.push([
        specifier.getStart(source),
        specifier.getEnd(),
        JSON.stringify(runtimePath(file, modules.get(specifier.text))),
      ]);
    ts.forEachChild(node, visit);
  };
  visit(source);
  for (const [start, end, name] of edits.reverse())
    text = text.slice(0, start) + name + text.slice(end);
  return text;
}

function runtimePath(file, name) {
  const path = relative(dirname(file), `src/${runtimeFolder}/${name}`);
  return slashes(path).startsWith(".") ? slashes(path) : `./${slashes(path)}`;
}

const helperModules = new Map([
  ...Object.keys(helperBugs).map((module) => [
    module,
    `${module.replace(/[^\w]+/g, "-").replace(/^-/, "")}.mjs`,
  ]),
]);

/** The module that a copy's src imports instead of the kit's: the same exports, with the helpers wrapped. */
function helperModule(module) {
  const names = Object.keys(helperBugs[module]);
  return [
    `export * from ${JSON.stringify(module)};`,
    `import * as real from ${JSON.stringify(module)};`,
    `import { helper, watchedAddon } from "./runtime.mjs";`,
    ...names.map(
      (name) =>
        `export const ${name} = helper(${JSON.stringify(name)}, real.${name});`,
    ),
    ...(module === define
      ? ["export const defineAddon = watchedAddon(real.defineAddon);"]
      : []),
  ].join("\n");
}

/** Kill a test process with the processes that it started. */
function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  try {
    if (process.platform === "win32") child.kill("SIGKILL");
    else process.kill(-child.pid, "SIGKILL");
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
  }
}

class Trials {
  children = new Set();
  copies = 0;
  records = 0;

  constructor(project, root, scratch) {
    this.project = project;
    this.root = root;
    this.scratch = scratch;
  }

  /** A copy of the project with changed sources. Packages resolve from the project's own node_modules. */
  async copy({ sources = new Map(), planted = {} } = {}) {
    const { directory, ts } = this.project;
    const copy = join(this.root, String(++this.copies));
    await mkdir(copy);
    for (const name of await readdir(directory))
      if (!leftOut.test(name))
        await cp(join(directory, name), join(copy, name), { recursive: true });
    const runtime = join(copy, "src", runtimeFolder);
    await mkdir(runtime);
    await copyFile(
      new URL("./runtime.mjs", import.meta.url),
      join(runtime, "runtime.mjs"),
    );
    await writeFile(join(runtime, "bug.json"), JSON.stringify(planted));
    for (const [module, name] of helperModules)
      if (this.project.modules.has(module))
        await writeFile(join(runtime, name), helperModule(module));
    for (const [file, text] of this.project.sources) {
      const changed = redirected(
        ts,
        file,
        sources.get(file) ?? text,
        helperModules,
      );
      if (changed !== text) await writeFile(join(copy, file), changed);
    }
    return copy;
  }

  /** Run one test file of a copy. Without `whole` it ends at the first test that fails. */
  async run(copy, test, { limit, whole = false } = {}) {
    const record = join(this.scratch, `record-${++this.records}.jsonl`);
    const env = {
      ...process.env,
      NO_COLOR: "1",
      NODE_COMPILE_CACHE: join(this.scratch, "compiled"),
      CLOCKIFY_PLANTED_RECORD: record,
    };
    // Both would make a test process talk to the test runner that this process may run in.
    delete env.NODE_TEST_CONTEXT;
    delete env.NODE_OPTIONS;
    delete env.FORCE_COLOR;
    const started = Date.now();
    const child = spawn(
      process.execPath,
      [...this.project.flags, "--test-reporter=tap", test],
      {
        cwd: copy,
        env,
        detached: process.platform !== "win32",
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    this.children.add(child);
    let output = "";
    let failed = false;
    let late = false;
    const read = (chunk) => {
      output = (output + chunk).slice(-20_000);
      if (!failed && /^\s*not ok\b(?!.*# (?:TODO|SKIP))/m.test(output)) {
        failed = true;
        // A PostgreSQL test drops its schema when it ends.
        if (!whole) stop(child);
      }
    };
    child.stdout.on("data", read);
    child.stderr.on(
      "data",
      (chunk) => (output = (output + chunk).slice(-20_000)),
    );
    const timer =
      limit &&
      setTimeout(() => {
        late = true;
        stop(child);
      }, limit);
    const code = await new Promise((done) => {
      child.on("error", () => done(-1));
      child.on("close", done);
    });
    clearTimeout(timer);
    this.children.delete(child);
    const parts = (await readFile(record, "utf8").catch(() => ""))
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    const sites = new Map();
    const seen = new Map();
    for (const part of parts) {
      for (const [id, differs] of Object.entries(part.sites))
        sites.set(id, sites.get(id) || differs);
      for (const [what, bodies] of part.seen)
        seen.set(what, new Set([...(seen.get(what) ?? []), ...bodies]));
    }
    return {
      ok: code === 0 && !failed && !late,
      ms: Date.now() - started,
      output,
      sites,
      seen,
      called: parts.some((part) => part.called),
      applied: parts.some((part) => part.applied),
    };
  }

  close() {
    for (const child of this.children) stop(child);
  }
}

async function inTurn(items, workers, work) {
  const queue = [...items.entries()];
  const results = [];
  await Promise.all(
    Array.from({ length: Math.min(workers, queue.length) }, async () => {
      for (let next = queue.shift(); next; next = queue.shift())
        results[next[0]] = await work(next[1]);
    }),
  );
  return results;
}

/** Take the test that finds a bug soonest, by its time and by how often it found one so far. */
function takeNext(tests, found) {
  const cost = ({ test, ms }) => {
    const { runs = 0, failures = 0 } = found.get(test) ?? {};
    return (ms * (runs + 2)) / (failures + 1);
  };
  const next = tests.reduce((a, b) => (cost(b) < cost(a) ? b : a));
  tests.splice(tests.indexOf(next), 1);
  return next;
}

const same = (a = new Set(), b = new Set()) =>
  a.size === b.size && [...a].every((item) => b.has(item));

/**
 * The first thing that somebody can see (an answer, a request to Clockify, a stored row) and that differs with the
 * bug. What two runs without the bug already show differently does not count.
 */
export function visibleDifference(right, rightAgain, wrong, wrongAgain) {
  for (const what of new Set([...right.keys(), ...wrong.keys()])) {
    const bodies = right.get(what);
    if (!same(bodies, rightAgain.get(what))) continue;
    if (same(bodies, wrong.get(what)) || same(bodies, wrongAgain.get(what)))
      continue;
    const was = [...(bodies ?? [])].find((body) => !wrong.get(what)?.has(body));
    const is = [...(wrong.get(what) ?? [])].find((body) => !bodies?.has(body));
    return { what: what.slice(0, 160), ...excerpts(was, is) };
  }
}

/** The part of two texts around their first difference. */
function excerpts(was, is) {
  if (was === undefined || is === undefined)
    return { was: was?.slice(0, 80), is: is?.slice(0, 80) };
  let at = 0;
  while (at < was.length && was[at] === is[at]) at++;
  const from = Math.max(0, at - 40);
  return { was: was.slice(from, at + 40), is: is.slice(from, at + 40) };
}

function loadTypeScript(directory) {
  for (const base of [join(directory, "package.json"), import.meta.url])
    try {
      return createRequire(base)("typescript");
    } catch (error) {
      if (error.code !== "MODULE_NOT_FOUND") throw error;
    }
  refuse("E_PLANTED", "typescript", "Run npm install first.");
}

async function load(directory) {
  const ts = loadTypeScript(directory);
  const json = async (name) =>
    JSON.parse(await readFile(join(directory, name), "utf8"));
  const [pkg, spec] = await Promise.all(
    ["package.json", "addon.spec.json"].map(json),
  );
  const sources = new Map();
  for (const file of await filesIn(directory, "src"))
    if (sourceFile.test(file))
      sources.set(file, await readFile(join(directory, file), "utf8"));
  const own = [...sources.keys()].filter(
    (file) => !file.startsWith("src/generated/"),
  );
  const uses = helperUses(ts, directory, own);
  return {
    directory,
    ts,
    spec,
    sources,
    uses,
    // The runtime's module of a package that the project does not import may not resolve.
    modules: new Set([
      define,
      ...[...helperModules.keys()].filter((module) =>
        [...sources.values()].some((text) => text.includes(`"${module}"`)),
      ),
    ]),
    sites: own.flatMap((file) => codeSites(ts, file, sources.get(file))),
    flags: testFlags(pkg.scripts?.test),
    tests: (await filesIn(directory, "tests")).filter((name) =>
      /^tests\/[^/]+\.test\.ts$/.test(name),
    ),
    whole: spec.store === "postgres",
  };
}

/**
 * Plant bugs in a copy of the project, run its tests against each and report the bugs that no test notices.
 *
 * A bug is reported when its tests pass although the add-on answers, sends or stores something else, or when no
 * test brings the add-on into the case that the bug is about. A bug in the add-on's own code that changes nothing
 * that anybody can see is not reported: `unseen` counts these.
 */
export async function checkPlantedBugs({ directory = ".", signal } = {}) {
  const started = Date.now();
  const project = await load(resolve(directory));
  const declared = await declaredBugs(project.directory, project.sources);
  const report = {
    directory: project.directory,
    ok: true,
    tried: 0,
    noticed: 0,
    missed: [],
    unseen: [],
    unreached: [],
    skipped: [],
  };
  const helpers = platformBugs(project.uses, project.spec);
  if (!helpers.length && !declared.length && !project.sites.length)
    return { ...report, ms: Date.now() - started };

  const root = await mkdtemp(join(project.directory, ".planted-"));
  const scratch = await mkdtemp(join(tmpdir(), "clockify-planted-"));
  const trials = new Trials(project, root, scratch);
  const clean = () => {
    trials.close();
    for (const folder of [root, scratch])
      rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
  };
  // A signal ends the process before the finally block runs, so clean up when one arrives.
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"];
  const interrupted = (name) => {
    clean();
    if (!process.listenerCount(name)) process.kill(process.pid, name);
  };
  for (const name of signals) process.once(name, interrupted);
  const aborted = () => trials.close();
  signal?.addEventListener("abort", aborted, { once: true });
  const workers = Math.min(MAX_WORKERS, availableParallelism());
  try {
    const probed = await trials.copy({
      sources: new Map(
        [...Map.groupBy(project.sites, ({ file }) => file)].map(
          ([file, sites]) => [
            file,
            probeSites(
              project.sources.get(file),
              sites,
              runtimePath(file, "runtime.mjs"),
            ),
          ],
        ),
      ),
    });
    const first = await inTurn(project.tests, workers, (test) =>
      trials.run(probed, test, { whole: true }),
    );
    // Tests that wait for real time can fail beside others. By itself such a test shows whether it runs in a copy.
    for (const [index, test] of project.tests.entries())
      if (!first[index].ok)
        first[index] = await trials.run(probed, test, { whole: true });
    signal?.throwIfAborted();
    const usable = project.tests
      .map((test, index) => ({ test, ...first[index] }))
      .filter(({ test, ok, output }) => {
        if (!ok) report.skipped.push({ test, output });
        return ok;
      });
    if (!usable.length)
      refuse(
        "E_PLANTED",
        "tests",
        `No test file passes in a copy of the project, so no planted bug can be tried. Make npm test pass first.\n${report.skipped[0]?.output ?? "There is no tests/*.test.ts."}`,
      );
    const differs = (id) => usable.filter(({ sites }) => sites.get(id));
    report.unreached = project.sites
      .filter(({ id }) => !usable.some(({ sites }) => sites.has(id)))
      .map(({ file, line }) => `${file}:${line}`);
    const code = chooseSites(
      project.sites.filter(({ id }) => differs(id).length),
      CODE_BUGS,
    ).map((site) => ({
      ...codeBug(site, project.sources.get(site.file)),
      tests: differs(site.id),
    }));
    const bugs = [...helpers, ...declared, ...code];

    const found = new Map();
    const again = new Map();
    const rerun = (test) => {
      if (!again.has(test))
        again.set(test, trials.run(probed, test, { whole: true }));
      return again.get(test);
    };
    await inTurn(bugs, workers, async (bug) => {
      signal?.throwIfAborted();
      report.tried++;
      const copy = await trials.copy(bug);
      const passed = [];
      const against = (test, ms) =>
        trials.run(copy, test, {
          whole: project.whole,
          limit: ms * SLOWER + GRACE_MS,
        });
      const left = [...(bug.tests ?? usable)];
      while (left.length) {
        const { test, ms, seen } = takeNext(left, found);
        const result = await against(test, ms);
        const { runs = 0, failures = 0 } = found.get(test) ?? {};
        found.set(test, {
          runs: runs + 1,
          failures: failures + (result.ok ? 0 : 1),
        });
        if (!result.ok) {
          report.noticed++;
          return rm(copy, { recursive: true, force: true });
        }
        passed.push({ test, ms, right: seen, ...result });
      }
      const { kind, places, bug: does, check, needs } = bug;
      const unnoticed = { kind, places, bug: does, check };
      const met = kind !== "platform" || passed.some(({ applied }) => applied);
      let difference;
      for (const { test, ms, right, seen } of met ? passed : []) {
        // Most bugs that no test notices show nothing in the first runs, so nothing needs a second run.
        if (!visibleDifference(right, right, seen, seen)) continue;
        const [rightAgain, wrongAgain] = await Promise.all([
          rerun(test),
          against(test, ms),
        ]);
        difference = visibleDifference(
          right,
          rightAgain.seen,
          seen,
          wrongAgain.seen,
        );
        if (difference) break;
      }
      if (kind === "platform" && !passed.some(({ called }) => called))
        report.missed.push({ ...unnoticed, why: "No test runs this code." });
      else if (!met)
        report.missed.push({ ...unnoticed, why: `No test has ${needs}.` });
      else if (difference || kind === "declared")
        report.missed.push({ ...unnoticed, ...(difference && { difference }) });
      else report.unseen.push(unnoticed);
      return rm(copy, { recursive: true, force: true });
    });
    signal?.throwIfAborted();
    report.ok = !report.missed.length;
    return { ...report, ms: Date.now() - started };
  } finally {
    for (const name of signals) process.off(name, interrupted);
    signal?.removeEventListener("abort", aborted);
    clean();
  }
}
