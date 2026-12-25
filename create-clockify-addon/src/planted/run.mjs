import { spawn } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import {
  copyFile,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  writeFile,
} from "node:fs/promises";
import { availableParallelism, tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { workflowRunsInvariants } from "../approval.mjs";
import { compilerHost } from "../compiler-host.mjs";
import { answersTest, recordedAnswers } from "../e2e.mjs";
import { signalGroup } from "../process-group.mjs";
import { loadTypeScript, onStop, removeFolder } from "../project-tools.mjs";
import { refuse } from "../schema.mjs";
import { nothingNoticed } from "./report.mjs";
import { dropSchemas } from "./schemas.mjs";
import {
  edgeBugs,
  entryReaders,
  helperBugs,
  helperBugTexts,
  otherUsersText,
  seedText,
  unreachedText,
  unshownText,
  zoneArgument,
} from "./helpers.mjs";
import { entryUsers, probePieces, unrunPieces } from "./entry-users.mjs";
import { chooseSites, codeSites, plantSite, probeSites } from "./sites.mjs";

const CODE_BUGS = 20;
/** How often a test runs again, without a bug and with it, before the bug counts as missed. */
const PAIRS = 3;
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
const clock = new URL("./clock.mjs", import.meta.url).href;
const schemaWatch = new URL("./schema-watch.mjs", import.meta.url).href;
const modules = new URL("./modules.mjs", import.meta.url).href;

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

/** The options of the test runner that take no value. The value of another one can be the next word. */
const switches = /^--test(?:-only|-force-exit|-update-snapshots|-randomize)?$/;
/** The options of node whose value is a file to load first, as in `--import ./tests/setup.ts`. */
const loads = /^(?:-r|--(?:require|import|loader|experimental-loader))$/;
const isTestPath = (word, at, words) =>
  /^(?:\.\/)?tests\//.test(word) && !loads.test(words[at - 1]);
const nested = /^tests\/.+\/[^/]+\.test\.ts$/;

/**
 * What the project's test script says: the flags of node without the ones that choose and order the test files, and
 * whether it runs a file in a folder of tests/.
 */
export function testScript(script = "") {
  const commands = [[]];
  for (const [word] of script.matchAll(
    /&&|\|\||[;|&]|\d?[<>]|(?:[^\s"';|&<>]|"[^"]*"|'[^']*')+/g,
  ))
    if (/^\d?[;|&<>]/.test(word)) commands.push([]);
    else commands.at(-1).push(word.replace(/["']/g, ""));
  const paths = commands
    .flatMap((words) => words.filter(isTestPath))
    .map((path) => {
      const glob = path
        .replace(/^\.\//, "")
        .replace(/[.+^$(){}|[\]\\]/g, "\\$&")
        .replace(/\*\*\/|\*|\?/g, (all) =>
          all === "**/" ? "(?:.*/)?" : all === "*" ? "[^/]*" : "[^/]",
        );
      return new RegExp(`^${glob}$`);
    });
  const command = commands.find(
    ([program, ...words]) => program === "node" && words.includes("--test"),
  );
  // Without a path, node finds each test file itself.
  const every = Boolean(command) && !command.some(isTestPath);
  const flags = [];
  const words = command?.slice(1) ?? ["--import", "tsx"];
  for (let at = 0; at < words.length; at++) {
    const word = words[at];
    if (!/^--test(?:-|$)/.test(word)) {
      if (!isTestPath(word, at, words)) flags.push(word);
    } else if (!word.includes("=") && !switches.test(word)) at++;
  }
  return {
    flags,
    runs: (file) =>
      nested.test(file) && (every || paths.some((path) => path.test(file))),
  };
}

/**
 * One bug that the project lists itself, or the reason why it cannot be planted: a place in src, its text and the text
 * that plants the bug. The generator writes some texts once for each page or view, so an entry can say `all` and plant
 * the bug at each of these places.
 */
function declaredBug(
  { bug, file, from, to, all = false },
  sources,
  typeErrors,
) {
  if (
    ![bug, file, from].every((value) => typeof value === "string" && value) ||
    typeof to !== "string"
  )
    return "needs bug, file, from and to as text.";
  if (typeof all !== "boolean") return '"all" must be true or false.';
  const outdated =
    "Write the entry for the code as it is now. Remove it only if the add-on no longer does what the bug is about.";
  const source = sources.get(file);
  if (source === undefined) return `there is no ${file}. ${outdated}`;
  const parts = source.split(from);
  const count = parts.length - 1;
  if (!count) return `${file} does not contain the text of "from". ${outdated}`;
  if (count > 1 && !all)
    return `${file} contains the text of "from" ${count} times. If the bug belongs at each of these places, add "all": true to the entry. If it belongs at one of them, make "from" longer.`;
  if (from === to) return '"to" is the same text as "from".';
  const changed = parts.join(to);
  const [error] = typeErrors(file, changed);
  if (error)
    return `${file} does not compile with "to", so no test could meet the bug: ${error}`;
  const lines = parts.slice(1).map(
    (_, at) =>
      parts
        .slice(0, at + 1)
        .join(from)
        .split("\n").length,
  );
  return {
    kind: "declared",
    places: [...new Set(lines)].map((line) => `${file}:${line}`),
    bug,
    check:
      "This add-on's tests/planted.json lists this bug because a check must notice it. Restore or write that check.",
    sources: new Map([[file, changed]]),
  };
}

/** The bugs of the project's own list. A list with a wrong entry is refused, and the message names each wrong one. */
async function declaredBugs(directory, sources, typeErrors) {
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
  const bugs = list.map((entry) =>
    declaredBug(entry ?? {}, sources, typeErrors),
  );
  const problems = bugs.flatMap((problem, index) => {
    const { bug } = list[index] ?? {};
    return typeof problem === "string"
      ? [`Entry ${index}${bug ? ` (${bug})` : ""}: ${problem}`]
      : [];
  });
  if (problems.length) wrong(problems.join("\n"));
  return bugs;
}

/** The types of the project's src: its program, and the compile errors that a changed file would have. */
function typesOf(ts, directory) {
  const { options, fileNames } = ts.parseJsonConfigFileContent(
    ts.readConfigFile(join(directory, "tsconfig.json"), ts.sys.readFile).config,
    ts.sys,
    directory,
  );
  const names = fileNames.filter((name) =>
    slashes(relative(directory, name)).startsWith("src/"),
  );
  const host = compilerHost(ts, directory, options);
  const parsed = new Map();
  const read = host.getSourceFile.bind(host);
  host.getSourceFile = (name, ...rest) => {
    if (!parsed.has(name)) parsed.set(name, read(name, ...rest));
    return parsed.get(name);
  };
  const program = ts.createProgram(names, options, host);
  // The search for helpers goes from a name to its parents, and the type checker sets them.
  program.getTypeChecker();
  const typeErrors = (file, text) => {
    const path = slashes(join(directory, file));
    const changed = ts.createProgram(
      names,
      options,
      {
        ...host,
        getSourceFile: (name, version, ...rest) =>
          slashes(name) === path
            ? ts.createSourceFile(name, text, version, true)
            : host.getSourceFile(name, version, ...rest),
      },
      program,
    );
    const source = changed.getSourceFile(path);
    return [
      ...changed.getSyntacticDiagnostics(source),
      ...changed.getSemanticDiagnostics(source),
    ].map(({ messageText }) =>
      ts.flattenDiagnosticMessageText(messageText, " "),
    );
  };
  return { program, typeErrors };
}

/**
 * Every use of a helper in the project's own code: which one, where, and whether it names a time zone. `file` is the
 * file that imports the helper from its package, so a bug can be planted for one file and not for the others.
 */
function helperUses(ts, directory, program, names) {
  const checker = program.getTypeChecker();
  const inUtc = (call, name) => {
    const [index, property] = zoneArgument[name];
    const argument = call.arguments[index];
    if (!argument) return true;
    let type = checker.getTypeAtLocation(argument);
    if (property) {
      const member = type.getProperty(property);
      if (!member) return true;
      // The type of a property written as `timeZone: "UTC"` is string, so read what was written.
      const written = member.valueDeclaration;
      type =
        written && ts.isPropertyAssignment(written)
          ? checker.getTypeAtLocation(written.initializer)
          : written && ts.isShorthandPropertyAssignment(written)
            ? checker.getTypeOfSymbolAtLocation(
                checker.getShorthandAssignmentValueSymbol(written),
                written,
              )
            : checker.getTypeOfSymbolAtLocation(member, argument);
    }
    return type.isStringLiteral() && type.value === "UTC";
  };
  const ownFile = (declaration) => {
    const file = declaration?.getSourceFile();
    const name = file && slashes(relative(directory, file.fileName));
    return name?.startsWith("src/") ? name : undefined;
  };
  const moduleOf = (declaration) => {
    let node = declaration;
    while (
      node &&
      !ts.isImportDeclaration(node) &&
      !ts.isExportDeclaration(node)
    )
      node = node.parent;
    return node?.moduleSpecifier?.text;
  };
  const known = (module, helper, file) =>
    helperBugs[module]?.[helper] && { module, helper, file };
  /** The helpers by their symbol, for a name that reaches a file through `export *` of another one. */
  const bySymbol = new Map();
  const target = (symbol) =>
    symbol.flags & ts.SymbolFlags.Alias
      ? checker.getAliasedSymbol(symbol)
      : symbol;
  for (const file of program.getSourceFiles())
    if (ownFile(file))
      for (const statement of file.statements) {
        const module =
          ts.isExportDeclaration(statement) &&
          !statement.exportClause &&
          statement.moduleSpecifier;
        const exported =
          module &&
          helperBugs[module.text] &&
          checker.getSymbolAtLocation(module);
        if (exported)
          for (const symbol of checker.getExportsOfModule(exported)) {
            const found = known(module.text, symbol.name, ownFile(file));
            if (found) bySymbol.set(target(symbol), found);
          }
      }
  /** Follow the imports from a name to the package that exports it. */
  const helperOf = (name) => {
    let symbol = ts.isShorthandPropertyAssignment(name.parent)
      ? checker.getShorthandAssignmentValueSymbol(name.parent)
      : checker.getSymbolAtLocation(name);
    if (!symbol) return;
    if (
      ts.isPropertyAccessExpression(name.parent) &&
      name.parent.name === name
    ) {
      const space = checker.getSymbolAtLocation(name.parent.expression);
      const from = space?.declarations?.[0];
      const found =
        from &&
        (ts.isNamespaceImport(from) || ts.isNamespaceExport(from)) &&
        known(moduleOf(from), name.text, ownFile(from));
      if (found) return found;
    }
    const last = target(symbol);
    while (symbol && symbol.flags & ts.SymbolFlags.Alias) {
      const from = symbol.declarations?.[0];
      const file = ownFile(from);
      if (!file) return;
      const module = moduleOf(from);
      const found = known(module, (from.propertyName ?? from.name)?.text, file);
      if (found) return found;
      // Another package can export the same helper. A bug is planted only in the modules of the list.
      if (module && !module.startsWith(".")) return;
      symbol = checker.getImmediateAliasedSymbol(symbol);
    }
    return bySymbol.get(last);
  };
  /** The call of the function that this name is, as `name()` or `space.name()`. */
  const callOf = (name) => {
    const { parent } = name;
    const callee =
      ts.isPropertyAccessExpression(parent) && parent.name === name
        ? parent
        : name;
    const call = callee.parent;
    if (ts.isCallExpression(call) && call.expression === callee) return call;
  };
  /** A call for its error only, such as the check of a time zone, has no result that a bug could change. */
  const forItsError = (name) => {
    const call = callOf(name);
    return call && ts.isExpressionStatement(call.parent);
  };
  const uses = new Map();
  for (const name of names) {
    const source = program.getSourceFile(join(directory, name));
    if (!source) continue;
    const visit = (node) => {
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
      const found =
        ts.isIdentifier(node) && !forItsError(node) && helperOf(node);
      if (found) {
        const { helper, file } = found;
        const key = `${helper} ${file}`;
        const use = uses.get(key) ?? {
          ...found,
          places: [],
          nodes: [],
          zone: false,
        };
        const { line } = source.getLineAndCharacterOfPosition(
          node.getStart(source),
        );
        use.places.push(`${name}:${line + 1}`);
        use.nodes.push(node);
        const call = callOf(node);
        use.zone ||= !zoneArgument[helper] || !call || !inUtc(call, helper);
        uses.set(key, use);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return [...uses.values()];
}

/** The bugs in the kit's helpers that this add-on's code can meet. */
function platformBugs(uses, spec) {
  const bugs = uses.flatMap(({ module, helper, file, places, nodes, zone }) =>
    helperBugs[module][helper]
      .filter((bug) => bug !== "utc" || zone)
      .map((bug) => ({ helper, bug, file, places, nodes })),
  );
  const deletes = Object.entries(spec.webhooks ?? {})
    .filter(([, { events = [], event }]) =>
      [event, ...events].some((name) => name?.endsWith("_DELETED")),
    )
    .map(([id]) => `src/handlers/webhooks.${id}.ts`);
  // A projection receives every event of its source.
  for (const [name, { changed }] of Object.entries(spec.projections ?? {}))
    deletes.push(
      changed
        ? `src/handlers/projections.${name}.changed.ts`
        : "addon.spec.json",
    );
  if (deletes.length)
    bugs.push({ helper: "defineAddon", bug: "deletes", places: deletes });
  return bugs.map(({ helper, bug, file, places, nodes }) => {
    const { bug: does, check, needs } = helperBugTexts[bug];
    return {
      kind: "platform",
      places,
      bug: `${helper === "defineAddon" ? "The add-on" : helper} ${does}.`,
      check,
      needs,
      planted: { helper, bug },
      file,
      nodes,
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

/**
 * The source with its imports of the kit's helpers taken from the runtime of the copy. With `right`, the helpers stay
 * the kit's own.
 */
function redirected(ts, file, text, modules, right) {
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
        JSON.stringify(
          runtimePath(
            file,
            (right ? "right-" : "") + modules.get(specifier.text),
          ),
        ),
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
function helperModule(module, right) {
  const names = right ? [] : Object.keys(helperBugs[module]);
  return [
    `export * from ${JSON.stringify(module)};`,
    `import * as real from ${JSON.stringify(module)};`,
    `import { helper, watchedAddon } from "./runtime.mjs";`,
    ...names.map(
      (name) =>
        `export const ${name} = helper(${JSON.stringify(name)}, real.${name});`,
    ),
    ...(module === define
      ? [
          "export const defineAddon = watchedAddon(real.defineAddon, real.redefineAddon);",
        ]
      : []),
  ].join("\n");
}

/** Kill a test process with the processes that it started. */
function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === "win32") child.kill("SIGKILL");
  else signalGroup(child, "SIGKILL");
}

class Trials {
  /** The test processes, and whether each one is a first run of a file without a bug. */
  children = new Map();
  ended = false;
  waiting = [];
  copies = 0;
  records = 0;

  constructor(project, root, scratch, workers) {
    this.free = workers;
    this.project = project;
    this.root = root;
    this.scratch = scratch;
    this.schemas = join(scratch, "schemas.jsonl");
  }

  /** Wait for `count` test processes to be free, and then run them together. */
  async together(count, work) {
    await new Promise((start) => {
      this.waiting.push({ count, start });
      this.next();
    });
    try {
      return await work();
    } finally {
      this.free += count;
      this.next();
    }
  }

  next() {
    while (this.waiting.length && this.waiting[0].count <= this.free) {
      const { count, start } = this.waiting.shift();
      this.free -= count;
      start();
    }
  }

  /** A copy of the project with changed sources. Packages resolve from the project's own node_modules. */
  async copy({ sources = new Map(), planted = {}, file: only } = {}) {
    const { directory, ts } = this.project;
    const copy = join(this.root, String(++this.copies));
    await mkdir(copy);
    for (const name of await readdir(directory))
      if (!leftOut.test(name))
        await cp(join(directory, name), join(copy, name), { recursive: true });
    const runtime = join(copy, "src", runtimeFolder);
    await mkdir(runtime);
    for (const name of ["runtime.mjs", "steady.mjs", "clone.mjs"])
      await copyFile(new URL(name, import.meta.url), join(runtime, name));
    // The bug of this copy: `{ helper, bug }`, or `{}` for a copy without a bug in a helper.
    await writeFile(
      join(runtime, "bug.mjs"),
      `export default ${JSON.stringify(planted)};\n`,
    );
    for (const [module, name] of helperModules)
      if (this.project.modules.has(module)) {
        await writeFile(join(runtime, name), helperModule(module));
        await writeFile(
          join(runtime, `right-${name}`),
          helperModule(module, true),
        );
      }
    for (const [file, text] of this.project.sources) {
      const changed = redirected(
        ts,
        file,
        sources.get(file) ?? text,
        helperModules,
        only !== undefined && file !== only,
      );
      if (changed !== text) await writeFile(join(copy, file), changed);
    }
    return copy;
  }

  /**
   * Run one test file of a copy. Without `whole` it ends at the first test that fails. `stopFirst` ends the runs that
   * are `first`.
   */
  run(copy, test, options) {
    return this.together(1, () => this.start(copy, test, options));
  }

  async start(copy, test, { limit, whole = false, first = false } = {}) {
    if (this.ended) return { ok: false };
    const record = join(this.scratch, `record-${++this.records}.jsonl`);
    const started = Date.now();
    this.clock ??= started - (started % 60_000);
    const env = {
      ...process.env,
      NO_COLOR: "1",
      NODE_COMPILE_CACHE: join(this.scratch, "compiled"),
      CLOCKIFY_PLANTED_COMPILED: join(this.scratch, "modules"),
      CLOCKIFY_PLANTED_RECORD: record,
    };
    // These would make a test process talk to the test runner that this process may run in.
    delete env.NODE_TEST_CONTEXT;
    delete env.FORCE_COLOR;
    // The workflow's verify also runs this check, and here the approved invariants must run.
    delete env[workflowRunsInvariants];
    // The options also reach the processes that a test starts, so that all of them have one clock.
    env.NODE_OPTIONS = `--import=${clock}`;
    if (this.project.whole) {
      env.NODE_OPTIONS += ` --import=${schemaWatch}`;
      env.CLOCKIFY_PLANTED_SCHEMAS = this.schemas;
    }
    env.CLOCKIFY_PLANTED_CLOCK = String(started - this.clock);
    const child = spawn(
      process.execPath,
      [
        ...this.project.flags,
        `--import=${modules}`,
        "--test-reporter=tap",
        test,
      ],
      {
        cwd: copy,
        env,
        detached: process.platform !== "win32",
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    this.children.set(child, first);
    let output = "";
    let failed = false;
    let late = false;
    let tested = false;
    const read = (chunk) => {
      output += chunk;
      tested ||= /^\s*(?:not )?ok \d/m.test(output);
      if (!failed && /^\s*not ok\b(?!.*# (?:TODO|SKIP))/m.test(output)) {
        failed = true;
        // A PostgreSQL test drops its schema when it ends.
        if (!whole) stop(child);
      }
      // Only now: the report of a failed rule can be longer than this, and it follows the line that says "not ok".
      output = output.slice(-20_000);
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
    // A process that was stopped can leave a line without its end.
    const parts = (await readFile(record, "utf8").catch(() => ""))
      .split("\n")
      .slice(0, -1)
      .map((line) => JSON.parse(line));
    const sites = new Map();
    const seen = new Map();
    for (const part of parts) {
      for (const [id, differs] of Object.entries(part.sites))
        sites.set(id, sites.get(id) || (differs ?? sites.get(id)));
      for (const [what, bodies] of part.seen)
        seen.set(what, new Set([...(seen.get(what) ?? []), ...bodies]));
    }
    return {
      ok: code === 0 && !failed && !late,
      // The process ended before a test did: the add-on did not load.
      loaded: tested || late || code === 0,
      late,
      ms: Date.now() - started,
      output,
      sites,
      seen,
      called: parts.some((part) => part.called),
      applied: parts.some((part) => part.applied),
      madeFor: parts.find((part) => part.madeFor)?.madeFor,
    };
  }

  /** End the first runs of the files that take too long. */
  stopFirst() {
    for (const [child, first] of this.children) if (first) stop(child);
  }

  close() {
    this.ended = true;
    for (const child of this.children.keys()) stop(child);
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

/** What makes a test file slow by nature: rules that play many records, and a Worker that it builds or starts. */
const slowByNature = /\bcheckInvariants\b|\bfrom ["'](?:esbuild|miniflare)["']/;

/** The test files: first those that are quick, and then those that are slow by nature. */
export async function bySpeed({ directory, tests }) {
  const read = (file) =>
    readFile(join(directory, file), "utf8").catch(() => "");
  const slow = new Set();
  for (const test of tests) {
    const text = await read(test);
    // A test often starts its Worker in a file beside it.
    const beside = [...text.matchAll(/\bfrom ["'](\.\/[^"']+)\.js["']/g)].map(
      ([, path]) => read(join(dirname(test), `${path}.ts`)),
    );
    const texts = [text, ...(await Promise.all(beside))];
    if (texts.some((text) => slowByNature.test(text))) slow.add(test);
  }
  return [
    tests.filter((test) => !slow.has(test)),
    tests.filter((test) => slow.has(test)),
  ];
}

/** The test that finds a bug soonest, by its time and by how often it found one so far. */
function soonest(tests, found) {
  const cost = ({ test, ms }) => {
    const { runs = 0, failures = 0 } = found.get(test) ?? {};
    return (ms * (runs + 2)) / (failures + 1);
  };
  return tests.reduce((a, b) => (cost(b) < cost(a) ? b : a));
}

const same = (a = new Set(), b = new Set()) =>
  a.size === b.size && [...a].every((item) => b.has(item));

/** An ID as Clockify writes one. */
const clockifyId = /\b[0-9a-f]{24}\b/g;
const idsIn = (seen) =>
  new Set(
    [...seen].flatMap(([what, bodies]) =>
      [what, ...bodies].flatMap((text) => text.match(clockifyId) ?? []),
    ),
  );

/** The IDs that two runs of one test have in common. */
export function commonIds(first, second) {
  const again = idsIn(second);
  return new Set([...idsIn(first)].filter((id) => again.has(id)));
}

/**
 * What a run showed, without the IDs that are not `known`. The emulator draws an ID at random when a test sends a
 * delivery that it makes up, so such an ID says nothing about a bug, and no author can give it a fixed value.
 */
export function withoutRandomIds(seen, known) {
  const hide = (text) =>
    text.replace(clockifyId, (id) => (known.has(id) ? id : "~"));
  const shown = new Map();
  for (const [what, bodies] of seen)
    shown.set(
      hide(what),
      new Set([...(shown.get(hide(what)) ?? []), ...[...bodies].map(hide)]),
    );
  return shown;
}

/** Whether all runs showed the same at one place. */
const alike = ([first, ...others], what) =>
  others.every((run) => same(first.get(what), run.get(what)));

/** What only the first run shows at one place, and what only the second one shows there. */
function between(what, right, wrong) {
  const [bodies, others] = [right, wrong].map(
    (run) => run.get(what) ?? new Set(),
  );
  const was = [...bodies].find((body) => !others.has(body));
  const is = [...others].find((body) => !bodies.has(body));
  return { what: what.slice(0, 160), ...excerpts(was, is) };
}

/**
 * The first thing that somebody can see (an answer, a request to Clockify, a stored row) and that differs with the
 * bug: the same in all runs without it (`rights`), and the same other thing in all runs with it (`wrongs`).
 */
export function visibleDifference(rights, wrongs) {
  const [right] = rights;
  const [wrong] = wrongs;
  for (const what of new Set([...right.keys(), ...wrong.keys()]))
    if (
      alike(rights, what) &&
      alike(wrongs, what) &&
      !same(right.get(what), wrong.get(what))
    )
      return between(what, right, wrong);
}

/** The values in a page or in JSON text. */
const values = (bodies = []) =>
  [...bodies].flatMap((body) =>
    body.split(/<[^>]*>|[,{}[\]"\\]+/).filter((value) => value.trim()),
  );

/**
 * The first thing that each run with the bug shows in another way than all runs without it, while the runs of one side
 * also differ among themselves. So nobody can tell whether the bug causes it. When the runs without the bug differ, each
 * run with it must hold a new value: a page that a test reads until a job ends also differs from run to run, but its
 * values are the same few.
 */
export function hiddenDifference(rights, wrongs) {
  const [right] = rights;
  const [wrong] = wrongs;
  const places = [...rights, ...wrongs].flatMap((run) => [...run.keys()]);
  for (const what of new Set(places)) {
    if (alike(rights, what)) {
      const differs = (run) => !same(right.get(what), run.get(what));
      if (alike(wrongs, what) || !wrongs.every(differs)) continue;
      return between(what, right, wrong);
    }
    const shown = new Set(rights.flatMap((run) => values(run.get(what))));
    const added = wrongs.map((run) =>
      values(run.get(what)).find((value) => !shown.has(value)),
    );
    if (added.includes(undefined)) continue;
    const others = new Set(
      rights.slice(1).flatMap((run) => values(run.get(what))),
    );
    const was = values(right.get(what)).find((value) => !others.has(value));
    return { what: what.slice(0, 160), ...excerpts(was, added[0]) };
  }
}

/**
 * The effect of a bug that no test notices: a `difference` that all runs show, or one that stays `undecided`. More runs
 * can end an effect, but they cannot begin one.
 */
export function effectOf(rights, wrongs) {
  const difference = visibleDifference(rights, wrongs);
  if (difference) return { difference };
  const undecided = hiddenDifference(rights, wrongs);
  return undecided && { undecided };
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

async function load(directory) {
  const ts =
    loadTypeScript(directory) ??
    refuse("E_PLANTED", "typescript", "Run npm install first.");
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
  const { program, typeErrors } = typesOf(ts, directory);
  const uses = helperUses(ts, directory, program, own);
  const script = testScript(pkg.scripts?.test);
  return {
    directory,
    ts,
    spec,
    sources,
    uses,
    typeErrors,
    usersOf: entryUsers({ ts, program, directory }),
    // The runtime's module of a package that the project does not import may not resolve.
    modules: new Set([
      define,
      ...[...helperModules.keys()].filter((module) =>
        [...sources.values()].some((text) =>
          [`"${module}"`, `'${module}'`].some((name) => text.includes(name)),
        ),
      ),
    ]),
    sites: own.flatMap((file) => codeSites(ts, file, sources.get(file))),
    flags: script.flags,
    tests: (await filesIn(directory, "tests")).filter(
      (name) => /^tests\/[^/]+\.test\.ts$/.test(name) || script.runs(name),
    ),
    whole: spec.store === "postgres",
  };
}

/**
 * Plant bugs in a copy of the project, run its tests against each and report the bugs that no test notices.
 *
 * A bug is noticed when a test fails twice on the copy with the bug. Only a test counts that the unchanged copy passes
 * twice at the same time. The files that are slow by nature run while the quick ones meet the bugs, and meet only the
 * bugs that no quick file notices. A bug is missed when its tests pass although the add-on answers, sends or stores something else, or
 * when no test brings the add-on into the case that the bug is about. A bug in the add-on's own code that changes
 * nothing that anybody can see is not reported as missed: `unseen` counts these.
 *
 * With `within` (seconds) it starts with the bugs that show a weak test most often and ends at that time. Then
 * `tried` is smaller than `planned`. A test file that has not passed twice when half of the time is over takes no part:
 * `slow` names it, and `onlySlow` the places whose bug only such a file could notice.
 *
 * With `part` (`{ number: 1, of: 2 }`) it tries only this part of the bugs. All parts together try each bug once. A slow
 * file runs twice without a bug in one of the parts. Another part does that only when it needs the file for a bug.
 */
export async function checkPlantedBugs({
  directory = ".",
  signal,
  within,
  part,
} = {}) {
  const started = Date.now();
  const project = await load(resolve(directory));
  const declared = await declaredBugs(
    project.directory,
    project.sources,
    project.typeErrors,
  );
  const report = {
    directory: project.directory,
    ok: true,
    planned: 0,
    tried: 0,
    noticed: 0,
    missed: [],
    undecided: [],
    unseen: [],
    untested: [],
    unreached: [],
    untried: [],
    slow: [],
    onlySlow: [],
    skipped: [],
    unrecorded:
      project.tests.includes(answersTest) &&
      !existsSync(join(project.directory, recordedAnswers)),
    worker: project.spec.runtime === "worker",
    ...(part && { part }),
  };
  const helpers = platformBugs(project.uses, project.spec);
  // The place in this list decides the part. The list does not depend on what the tests reach, which can be another
  // thing on the machine that tries the other part.
  const possible = [...helpers, ...declared, ...project.sites];
  const inPart = (bug) =>
    !part || possible.indexOf(bug) % part.of === part.number - 1;
  report.planned =
    [...helpers, ...declared].filter(inPart).length +
    Math.min(project.sites.filter(inPart).length, CODE_BUGS);
  if (!report.planned) return { ...report, ms: Date.now() - started };

  const root = await mkdtemp(join(project.directory, ".planted-"));
  const scratch = await mkdtemp(join(tmpdir(), "clockify-planted-"));
  const workers = Math.min(MAX_WORKERS, availableParallelism());
  const trials = new Trials(project, root, scratch, workers);
  const clean = () => {
    trials.close();
    dropSchemas(project.directory, trials.schemas);
    for (const folder of [root, scratch])
      rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
  };
  /** Free the space of a copy early. `clean` deletes what stays, so this never ends the check. */
  const removeCopy = (copy) => removeFolder(copy).catch(() => undefined);
  // A signal ends the process before the finally block runs, so clean up when one arrives.
  const watched = onStop(clean);
  const aborted = () => trials.close();
  signal?.addEventListener("abort", aborted, { once: true });
  const timer =
    within !== undefined &&
    setTimeout(aborted, Math.max(0, within * 1000 - (Date.now() - started)));
  const first = new Map();
  let half = false;
  let late = false;
  // The second half of a time limit is for the bugs. Then the files that have passed are enough, and the others end.
  const goOn = () => {
    late =
      half && [...first.values()].some((runs) => runs.every(({ ok }) => ok));
    if (late) trials.stopFirst();
  };
  const halfTime =
    within !== undefined &&
    setTimeout(
      () => {
        half = true;
        goOn();
      },
      Math.max(0, within * 500 - (Date.now() - started)),
    );
  const finished = () => {
    signal?.throwIfAborted();
    report.ok =
      !report.missed.length &&
      !report.undecided.length &&
      !nothingNoticed(report);
    return { ...report, ms: Date.now() - started };
  };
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
    const alone = async (test, first = false) =>
      first && late
        ? { ok: false }
        : trials.start(probed, test, { whole: true, first });
    /**
     * The unchanged copy runs a file twice at once. A test that needs a port or much time for itself fails here, and
     * would also fail beside the runs with a bug.
     */
    const twice = (test, first) =>
      trials.together(Math.min(2, workers), async () => {
        const run = () => alone(test, first);
        return workers > 1
          ? Promise.all([run(), run()])
          : [await run(), await run()];
      });
    /** The files that can notice a bug: what each one reaches, and its two runs when they were needed. */
    const usable = [];
    const leaveOut = (test, output, unstable) =>
      report.skipped.push({ test, output, ...(unstable && { unstable }) });
    const firstRuns = async (test, pair = true) => {
      const runs = pair
        ? await twice(test, true)
        : [await trials.together(1, () => alone(test, true))];
      if (late || trials.ended) return;
      first.set(test, runs);
      goOn();
      const failed = runs.find(({ ok }) => !ok);
      if (!failed) {
        const [{ ms, sites }] = runs;
        usable.push({ test, ms, sites, ...(pair && { pair: runs }) });
        return;
      }
      // By itself such a test shows whether it runs in a copy at all.
      const single = await trials.together(workers, () => alone(test));
      if (trials.ended) return;
      if (single.ok) leaveOut(test, failed.output, true);
      else leaveOut(test, single.output);
    };
    /** The two runs of a file at once, or nothing for a file that does not pass both: it takes no part any more. */
    const pairOf = async (file) => {
      const runs = await (file.pair ??= twice(file.test));
      const failed = runs.find(({ ok }) => !ok);
      if (!failed) return runs;
      if (trials.ended || !usable.includes(file)) return;
      usable.splice(usable.indexOf(file), 1);
      leaveOut(file.test, failed.output, true);
    };

    const [quick, slow] = await bySpeed(project);
    await Promise.all(quick.map((test) => firstRuns(test)));
    const tooSlow = (tests) => tests.filter((test) => !first.has(test));
    if (trials.ended) {
      report.slow = tooSlow([...quick, ...slow]);
      return finished();
    }
    const differs = ({ id }) => usable.some(({ sites }) => sites.get(id));
    const covered = project.sites.every(differs);
    const own = slow.filter(
      (_, at) => !part || at % part.of === part.number - 1,
    );
    const others = slow.filter((test) => !own.includes(test));
    // Without a time limit, all of them start now and the bugs run beside them. With one, most processes are for the bugs.
    const slowRuns = (async () => {
      const work = [
        ...own.map((test) => () => firstRuns(test)),
        // What only such a file reaches or tests exactly decides about the bugs and the report.
        ...(covered ? [] : others.map((test) => () => firstRuns(test, false))),
      ];
      if (within === undefined) await Promise.all(work.map((run) => run()));
      else for (const run of work) await run();
    })();

    const found = new Map();
    const unstable = new Set();
    /** The bugs that no file noticed so far. */
    const open = [];
    /** Whether each file has run that takes part. */
    let all = false;
    const tryBug = async (trial) => {
      const { bug, met, passed, wavering } = trial;
      while (!trials.ended) {
        const left = usable.filter(({ test }) => !met.has(test));
        const reaching = left.filter(
          ({ sites }) => !bug.site || sites.get(bug.site),
        );
        // Nothing is recorded in a Worker, so any other test may run this place there.
        const files =
          reaching.length || !all || !report.worker ? reaching : left;
        if (!files.length) break;
        const file = soonest(files, found);
        const { test } = file;
        met.add(test);
        if (unstable.has(test)) {
          wavering.push(test);
          continue;
        }
        trial.copy ??= await trials.copy(bug);
        const result = await against(trial, file);
        if (trials.ended) return;
        const { runs = 0, failures = 0 } = found.get(test) ?? {};
        found.set(test, {
          runs: runs + 1,
          failures: failures + (result.ok ? 0 : 1),
        });
        if (result.ok) {
          passed.push({ file, result });
          continue;
        }
        if (!result.loaded && bug.kind === "declared")
          refuse(
            "E_PLANTED",
            declaredFile,
            `${bug.places[0]} (${bug.bug}): with this bug ${test} does not load, so no test could meet it.\n${result.output}`,
          );
        if (!result.loaded) continue;
        const pair = await pairOf(file);
        const again = pair && (await against(trial, file));
        if (trials.ended) return;
        if (!pair) continue;
        if (!again.ok) {
          report.tried++;
          report.noticed++;
          return removeCopy(trial.copy);
        }
        wavering.push(test);
        if (unstable.has(test)) continue;
        unstable.add(test);
        leaveOut(
          test,
          `${result.output}\nThe same bug again: the test passed.`,
          true,
        );
      }
      if (trials.ended) return;
      if (all) await judge(trial);
      else open.push(trial);
    };
    const against = ({ copy }, { test, ms }) =>
      trials.run(copy, test, {
        whole: project.whole,
        limit: ms * SLOWER + GRACE_MS,
      });
    const noTest = report.worker ? "No test in Node" : "No test";
    /** The effect of a bug on what a file sees, with `result` as the first run on the copy with the bug. */
    const effectIn = async (trial, file, result) => {
      const pair = await pairOf(file);
      if (trials.ended || !pair) return;
      const ids = commonIds(pair[0].seen, pair[1].seen);
      const shown = (run) => withoutRandomIds(run.seen, ids);
      const runs = [pair.map(shown), [shown(result)]];
      // Most bugs that no test notices show nothing in the first run, so nothing needs a second run.
      let effect = effectOf(...runs);
      for (let more = 0; effect && more < PAIRS; more++) {
        // In turn, so both meet the same load: it decides how many states of a page a test sees until a job ends.
        const right = await trials.run(probed, file.test, { whole: true });
        const wrong = await against(trial, file);
        if (trials.ended) return;
        runs[0].push(shown(right));
        runs[1].push(shown(wrong));
        effect = effectOf(...runs);
      }
      return effect;
    };
    const controls = new Map();
    /**
     * Whether the test file shows what the add-on does with the entries that it reads at this place: with more of them
     * inside the same period, the test fails or somebody sees a difference. Each place and file is tried once.
     */
    const controlOf = (bug, file) => {
      const { helper } = bug.planted;
      const place = JSON.stringify([helper, bug.places]);
      const planted = { helper, made: "control" };
      const copies = controls.get(place) ?? {
        copy: trials.copy({ ...bug, planted }),
        files: new Map(),
      };
      controls.set(place, copies);
      const tried =
        copies.files.get(file.test) ??
        (async () => {
          const trial = { copy: await copies.copy };
          const result = await against(trial, file);
          // A test that only takes too long shows nothing.
          const shows = result.ok
            ? (await effectIn(trial, file, result))?.difference
            : !result.late &&
              (await pairOf(file)) &&
              !(await against(trial, file)).ok;
          return { shows: Boolean(shows), madeFor: result.madeFor };
        })();
      copies.files.set(file.test, tried);
      return tried;
    };
    const readers = new Map();
    /**
     * The other code that can use what is read at this place: what none of these test files runs, or else the other uses of
     * a read that several share. A visible effect in one use does not tell which of them showed it.
     */
    const otherUsersOf = (bug, reading) => {
      const key = JSON.stringify([bug.planted.helper, bug.places]);
      const known =
        readers.get(key) ??
        (async () => {
          const { shared, pieces } = project.usersOf(bug.nodes);
          const sources = new Map(
            [...Map.groupBy(pieces, ({ file }) => file)].map(([file, some]) => [
              file,
              probePieces(
                project.sources.get(file),
                some,
                runtimePath(file, "runtime.mjs"),
              ),
            ]),
          );
          const copy = await trials.copy({ sources });
          const runs = await Promise.all(
            reading.map(({ file }) =>
              trials.run(copy, file.test, { whole: true }),
            ),
          );
          removeCopy(copy);
          const ran = new Set(
            runs.flatMap(({ sites }) => [...(sites?.keys() ?? [])]),
          );
          const unrun = unrunPieces(pieces, ran);
          return unrun.length ? unrun : shared;
        })();
      readers.set(key, known);
      return known;
    };
    /**
     * Whether an entry at the edge that no test has would change nothing either, because the add-on itself leaves it out.
     * Then no test can show the bug, and none is missing. This needs a test file that does show the entries inside the
     * period. For another bug than one at the edge, such an entry is the control itself and proves nothing.
     */
    const leavesOut = async (missing) => {
      const { bug, passed } = missing;
      if (!entryReaders.has(bug.planted?.helper)) return false;
      const reading = passed.filter(({ result }) => result.called);
      const { bug: name } = bug.planted;
      let read = false;
      let shown = false;
      for (const { file } of reading) {
        const { shows, madeFor } = await controlOf(bug, file);
        if (trials.ended) return false;
        read ||= Boolean(madeFor);
        shown ||= shows;
        missing.example ??= seedText(name, madeFor);
      }
      missing.unshown = read && !shown;
      if (!shown || !edgeBugs.has(name)) return false;
      const made = { ...bug.planted, made: "edge" };
      const trial = { copy: await trials.copy({ ...bug, planted: made }) };
      try {
        for (const { file } of reading) {
          const result = await against(trial, file);
          if (!result.ok || (await effectIn(trial, file, result))) return false;
        }
      } finally {
        removeCopy(trial.copy);
      }
      missing.others = await otherUsersOf(bug, reading);
      return !trials.ended && !missing.others.length;
    };
    /** What an entry reader's test may also lack: a use of the entries that somebody sees, and code that no test runs. */
    const alsoMissing = ({ bug: { file, planted }, unshown, others }) => {
      if (!entryReaders.has(planted?.helper)) return "";
      const beside = report.unreached.filter(({ place }) =>
        place.startsWith(`${file}:`),
      );
      return (
        (unshown ? ` ${unshownText(noTest)}` : "") +
        (others?.length ? ` ${otherUsersText(noTest, others)}` : "") +
        unreachedText(noTest, beside, project.sources.get(file))
      );
    };
    /** Say what it means that no file noticed this bug. */
    const judge = async (trial) => {
      const { bug, copy, passed, wavering } = trial;
      const { kind, places, bug: does, check, needs } = bug;
      const remove = () => copy && removeCopy(copy);
      if (report.slow.length) {
        // A file that took no part may notice it.
        report.onlySlow.push(...places);
        return remove();
      }
      const unnoticed = { kind, places, bug: does, check };
      const applied = passed.some(({ result }) => result.applied);
      const met = kind !== "platform" || applied;
      let difference;
      let undecided;
      for (const { file, result } of met ? passed : []) {
        const effect = await effectIn(trial, file, result);
        if (trials.ended) return;
        difference = effect?.difference;
        if (difference) break;
        undecided ??= effect?.undecided;
      }
      const pointless = !met && (await leavesOut(trial));
      if (trials.ended) return;
      report.tried++;
      if (
        kind === "platform" &&
        passed.length &&
        !passed.some(({ result }) => result.called)
      )
        report.missed.push({ ...unnoticed, why: `${noTest} runs this code.` });
      else if (!met && passed.length && !pointless)
        report.missed.push({
          ...unnoticed,
          why: `${noTest} has ${needs}.${alsoMissing(trial)}`,
          ...(trial.example && { example: trial.example }),
        });
      else if (difference || kind === "declared")
        report.missed.push({ ...unnoticed, ...(difference && { difference }) });
      else if (!passed.length && wavering.length)
        report.missed.push({
          ...unnoticed,
          why: `Only a test that fails now and then runs this code: ${wavering.join(", ")}.`,
        });
      else if (undecided)
        report.undecided.push({ ...unnoticed, difference: undecided });
      else
        report.unseen.push({
          ...unnoticed,
          ...(pointless && {
            why: `${noTest} has ${needs}, and one would change nothing: the add-on leaves it out.`,
          }),
          ...(!passed.length && { why: "With it, the add-on does not load." }),
        });
      return remove();
    };

    const choose = () => chooseSites(project.sites.filter(differs), CODE_BUGS);
    // With more places than bugs, which places get one depends on what all files reach.
    const early = covered || project.sites.length <= CODE_BUGS ? choose() : [];
    const codeBugs = (sites) =>
      sites
        .filter(inPart)
        .map((site) => codeBug(site, project.sources.get(site.file)));
    const trialsOf = (bugs) =>
      bugs.map((bug) => ({ bug, met: new Set(), passed: [], wavering: [] }));
    const soon = trialsOf([
      ...helpers.filter(inPart),
      ...codeBugs(early),
      ...declared.filter(inPart),
    ]);
    const soonDone = inTurn(soon, workers, tryBug);
    // This waits for the slow files alone, so the bugs that need them start while others of these bugs still run.
    soonDone.catch(() => {});
    await Promise.all([slowRuns, covered && soonDone]);
    // A file without a run so far can notice what is left.
    const missing = covered && open.length ? others : [];
    if (!late) await Promise.all(missing.map((test) => firstRuns(test)));
    clearTimeout(halfTime);
    report.slow = tooSlow([...quick, ...own, ...(covered ? missing : others)]);
    if (trials.ended) {
      await soonDone;
      return finished();
    }
    if (!usable.length)
      refuse(
        "E_PLANTED",
        "tests",
        `No test file passes in a copy of the project, so no planted bug can be tried. Make npm test pass first.\n${report.skipped[0]?.output ?? "There is no tests/*.test.ts."}`,
      );
    const place = ({ file, line, original }) => ({
      place: `${file}:${line}`,
      code: original,
    });
    const reached = (how) => usable.some(({ sites }) => how(sites));
    report.unreached = project.sites
      .filter(({ id }) => !reached((sites) => sites.has(id)))
      .map(place);
    report.untested = project.sites
      .filter(
        (site) =>
          !differs(site) && reached((sites) => sites.get(site.id) === false),
      )
      .map(place);
    if (report.slow.length) {
      // A file that took no part may reach these places.
      const { unreached, untested } = report;
      report.onlySlow = [...unreached, ...untested].map(({ place }) => place);
      report.unreached = report.untested = [];
    }
    const chosen = choose();
    report.untried = project.sites
      .filter((site) => differs(site) && !chosen.includes(site))
      .map(place);
    const last = trialsOf(
      codeBugs(chosen.filter((site) => !early.includes(site))),
    );
    if (!report.slow.length) report.planned = soon.length + last.length;
    // From here on a bug of the first ones that no file notices is judged at once and does not come into `open`.
    all = true;
    await Promise.all([soonDone, inTurn([...open, ...last], workers, tryBug)]);
    return finished();
  } finally {
    clearTimeout(timer);
    clearTimeout(halfTime);
    watched();
    signal?.removeEventListener("abort", aborted);
    clean();
  }
}
