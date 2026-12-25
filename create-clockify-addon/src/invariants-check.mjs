import { spawn } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { sdk } from "./compile.mjs";
import { locate } from "./project-tools.mjs";
import { compilerHost } from "./compiler-host.mjs";
import { installAdvice } from "./install-advice.mjs";
import { any, sourceReader } from "./invariants-source.mjs";
import { eslintConfig, lintRules, project, tsconfig } from "./project.mjs";
import { refuse } from "./schema.mjs";
import { settingFields } from "./setting-advice.mjs";
import { wraps } from "./syntax.mjs";
import { sameText } from "./text.mjs";
import { timeText, timeTextAdvice } from "./time-text.mjs";

/**
 * What the approved workflow/invariants.ts can show wrong before any code is generated: its types, the routes,
 * webhooks and settings that its steps name, the options for the emulator, the faults and the migrations.
 */

const testkit = "@apet97/clockify115-testkit";
const file = "workflow/invariants.ts";
const trialTimeoutMs = 120_000;
const shownDiagnostics = 10;
/** Where a module may resolve from when the project has no node_modules yet. */
const creator = fileURLToPath(import.meta.url);
/** The harness interfaces whose calls name a part of the add-on or pick one. A project's own function of the same name is none. */
const harness = new Set([
  "InvariantWorld",
  "InvariantEmulator",
  "AddonEmulator",
  "InvariantRandom",
]);
/**
 * The files of src that `generate` writes for this spec, by path. The invariants can import them before they exist.
 * A handler that the author wrote stays as it is.
 */
function generatedFiles(directory, plan) {
  return new Map(
    Object.entries(project(plan, {})).filter(
      ([name]) =>
        name.startsWith("src/generated/") ||
        (name.startsWith("src/") && !existsSync(join(directory, name))),
    ),
  );
}

/** The TypeScript program of the invariants, with the option names that the harness and the emulator know. */
function programOf(ts, directory, generated) {
  const config = join(directory, "tsconfig.json");
  const { options } = existsSync(config)
    ? ts.getParsedCommandLineOfConfigFile(
        config,
        {},
        { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {} },
      )
    : ts.convertCompilerOptionsFromJson(tsconfig.compilerOptions, directory);
  const settings = { ...options, noEmit: true };
  const target = join(directory, file);
  const names = join(directory, "workflow/.known-options.ts");
  const known = `import type { CheckInvariantsOptions } from "${sdk}/testing";
import type { EmulateAddonOptions } from "${testkit}/addon";
import type { EmulatorFault } from "${testkit}/emulator";
export declare const known: { suite: CheckInvariantsOptions; emulator: EmulateAddonOptions; fault: EmulatorFault };
`;
  const host = compilerHost(ts, directory, settings);
  const bases = [target, creator, resolve("package.json")];
  const { getSourceFile, fileExists, directoryExists } = host;
  const { readFile: readText } = host;
  const virtual = new Map([[names, known]]);
  for (const [name, text] of generated)
    virtual.set(join(directory, name), text);
  const folders = new Set([...virtual.keys()].map(dirname));
  folders.add(join(directory, "src"));
  host.fileExists = (name) => virtual.has(name) || fileExists(name);
  host.directoryExists = (name) => folders.has(name) || directoryExists(name);
  host.readFile = (name) => virtual.get(name) ?? readText(name);
  host.getSourceFile = (name, version, ...rest) =>
    virtual.has(name)
      ? ts.createSourceFile(name, virtual.get(name), version, true)
      : getSourceFile(name, version, ...rest);
  const cache = ts.createModuleResolutionCache(
    directory,
    host.getCanonicalFileName,
    settings,
  );
  host.getModuleResolutionCache = () => cache;
  host.resolveModuleNameLiterals = (literals, from, redirect, _options, at) =>
    literals.map((literal) => {
      const mode = ts.getModeForUsageLocation(at, literal, settings);
      let found;
      for (const base of /^\.{0,2}\//.test(literal.text)
        ? [from]
        : [from, ...bases]) {
        found = ts.resolveModuleName(
          literal.text,
          base,
          settings,
          host,
          cache,
          redirect,
          mode,
        );
        if (found.resolvedModule) break;
      }
      return found;
    });
  host.resolveTypeReferenceDirectiveReferences = (references, from, redirect) =>
    references.map((reference) => {
      const name =
        typeof reference === "string" ? reference : reference.fileName;
      let found;
      for (const base of [from, ...bases]) {
        found = ts.resolveTypeReferenceDirective(
          name,
          base,
          settings,
          host,
          redirect,
        );
        if (found.resolvedTypeReferenceDirective) break;
      }
      return found;
    });
  const program = ts.createProgram({
    rootNames: [target, names],
    options: settings,
    host,
  });
  return {
    program,
    source: program.getSourceFile(target),
    names: program.getSourceFile(names),
  };
}

const moduleMissing = 2307;

/** The type errors of the invariants file, each as one line with its advice. */
function typeErrors(ts, program, source) {
  const found = [
    ...program.getSyntacticDiagnostics(source),
    ...program.getSemanticDiagnostics(source),
  ];
  const lines = found.slice(0, shownDiagnostics).map((diagnostic) => {
    const { line } = source.getLineAndCharacterOfPosition(diagnostic.start);
    return `${file}:${line + 1} TS${diagnostic.code} ${ts.flattenDiagnosticMessageText(diagnostic.messageText, " ")} ${
      diagnostic.code === moduleMissing
        ? `The invariants can import packages and the files that generate writes to src/generated. Put other code into ${file}.`
        : "The invariants test compiles this file. Correct the type."
    }`;
  });
  const rest = found.length - lines.length;
  return rest > 0 ? [...lines, `and ${rest} more`] : lines;
}

/** Each time as text that the invariants turn into a number. A rule that compares it never fails. */
function timeTexts(ts, program, source) {
  const asNumber = timeText(ts, program.getTypeChecker());
  const found = [];
  source.forEachChild(function visit(node) {
    node.forEachChild(visit);
    const what = asNumber(node);
    if (!what) return;
    const { line } = source.getLineAndCharacterOfPosition(node.getStart());
    found.push(
      `${file}:${line + 1} turns a time that is text into a number with ${what}. ${timeTextAdvice}`,
    );
  });
  return found;
}

/** The files that the approval covers through the spec: the spec, and what generate writes from it. */
const fromSpec = (name) =>
  name.startsWith("src/generated/") ||
  ["addon.spec.json", "manifest.json"].includes(name);

/** Whether an import or an export takes only types, which no run reads. */
function typesOnly(ts, node) {
  const { importClause: clause = node } = node;
  if (clause.isTypeOnly) return true;
  const { elements } = clause.namedBindings ?? clause.exportClause ?? {};
  return (
    !clause.name &&
    elements?.length > 0 &&
    elements.every(({ isTypeOnly }) => isTypeOnly)
  );
}

/** Each import of code of the project that the approval does not cover: the rules could change with it unseen. */
function uncoveredImports(ts, source) {
  const found = [];
  source.forEachChild(function visit(node) {
    node.forEachChild(visit);
    const from =
      ts.isImportDeclaration(node) || ts.isExportDeclaration(node)
        ? !typesOnly(ts, node) && node.moduleSpecifier
        : ts.isCallExpression(node) &&
          node.expression.kind === ts.SyntaxKind.ImportKeyword &&
          node.arguments[0];
    if (!from || !/^\.{0,2}\//.test(from.text)) return;
    const name = join(dirname(file), from.text);
    if (fromSpec(name)) return;
    const { line } = source.getLineAndCharacterOfPosition(from.getStart());
    found.push(
      `${file}:${line + 1} imports ${name}, which the approval does not cover. A change there changes the rules, and nobody approves it. Put the code into ${file}. A test can import it from there.`,
    );
  });
  return found;
}

const lintConfig = "eslint.config.mjs";

/** Whether the project has a lint config that is not the text of this generator. */
async function ownLintConfig(directory) {
  const path = join(directory, lintConfig);
  return (
    existsSync(path) &&
    !(await sameText(lintConfig, await readFile(path, "utf8"), eslintConfig))
  );
}

/**
 * What `npm run lint` of the project says about the invariants, each as one line. The generated config needs no
 * install in the project. A config that the author changed can load anything, so only the project can load it.
 */
async function lintErrors(directory, program, source) {
  const load = (name) => {
    const found = locate(name, directory);
    if (!found) refuse("E_SPEC_PEER", name, installAdvice(name, directory));
    return found.load(found.file);
  };
  const { ESLint } = load("eslint");
  const own = await ownLintConfig(directory);
  const generated = own
    ? []
    : [
        ...load("typescript-eslint").configs.recommended,
        { files: ["**/*.ts"], rules: lintRules },
      ];
  const eslint = new ESLint({
    cwd: directory,
    overrideConfigFile: own ? null : true,
    overrideConfig: [
      ...generated,
      // The program knows the files that generate writes for this spec. The files on disk can be older.
      {
        files: ["**/*.ts"],
        languageOptions: {
          parserOptions: { projectService: false, programs: [program] },
        },
      },
    ],
  });
  let results;
  try {
    results = await eslint.lintText(source.text, {
      filePath: source.fileName,
      warnIgnored: false,
    });
  } catch (error) {
    if (error.code !== "ERR_MODULE_NOT_FOUND") throw error;
    refuse(
      "E_SPEC_PEER",
      lintConfig,
      `${error.message.split("\n")[0]}. Run npm install in the project.`,
    );
  }
  return results
    .flatMap(({ messages }) => messages)
    .slice(0, shownDiagnostics)
    .map(
      ({ line, ruleId, message }) =>
        `${file}:${line} ${ruleId ? `${ruleId} ` : ""}${message} npm run lint refuses this.`,
    );
}

/** The property names that a type has, and the texts that a property may hold when it takes only fixed ones. */
function shapeOf(checker, ts, type, at, depth = 0) {
  const parts = (type.isUnion() ? type.types : [type]).filter(
    (part) => !(part.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null)),
  );
  if (parts.length && parts.every((part) => part.isStringLiteral()))
    return { values: parts.map((part) => part.value) };
  if (
    depth > 2 ||
    !parts.length ||
    parts.some(
      (part) =>
        !(part.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection)) ||
        checker.isArrayType(part) ||
        part.getCallSignatures().length ||
        checker.getIndexInfosOfType(part).length,
    )
  )
    return {};
  const props = {};
  for (const part of parts)
    for (const property of checker.getPropertiesOfType(part))
      props[property.name] = shapeOf(
        checker,
        ts,
        checker.getTypeOfSymbolAtLocation(property, at),
        at,
        depth + 1,
      );
  return { props };
}

/** The options that the harness and the emulator know, as their type declarations name them. */
function knownOptions(ts, program, names) {
  const checker = program.getTypeChecker();
  let known;
  names.forEachChild((node) => {
    if (ts.isVariableStatement(node))
      known = checker.getTypeAtLocation(
        node.declarationList.declarations[0].name,
      );
  });
  const member = (name) =>
    checker.getTypeOfSymbolAtLocation(known.getProperty(name), names);
  const shape = (type) => shapeOf(checker, ts, type, names);
  const element = (name) =>
    shape(
      checker.getIndexTypeOfType(
        checker.getNonNullableType(
          checker.getTypeOfSymbolAtLocation(
            member("suite").getProperty(name),
            names,
          ),
        ),
        ts.IndexKind.Number,
      ),
    );
  const fault = member("fault");
  const faults = {};
  for (const part of fault.isUnion() ? fault.types : [fault]) {
    const { kind, ...props } = shape(part).props ?? {};
    for (const name of kind?.values ?? [])
      faults[name] = Object.keys({ kind, ...props });
  }
  return {
    suite: shape(member("suite")),
    rule: element("invariants"),
    step: element("steps"),
    emulator: shape(member("emulator")),
    faults,
  };
}

/** The add-on's paths and events that a step can call, from the compiled spec. */
function partsOf(plan) {
  const { manifest, slots } = plan;
  const routes = slots.flatMap(({ route }) => (route ? [route] : []));
  return {
    posts: routes.filter(({ method }) => method === "POST").map((r) => r.path),
    routes,
    pages: [
      ...(manifest.components ?? []).map(({ path }) => path),
      ...(typeof manifest.settings === "string" ? [manifest.settings] : []),
    ],
    webhooks: manifest.webhooks ?? [],
    settings:
      plan.spec.settings?.kind === "managed"
        ? settingFields(plan.spec.settings).map(({ field }) => field.id)
        : [],
  };
}

const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const pattern = (text) =>
  new RegExp(`^${text.split(any).map(escaped).join(".*")}$`);

/** Whether a path that a step calls, known in full or in part, can be this route of the spec. */
function reaches(called, route) {
  const path = "/" + called.split("?")[0].replace(/^\/+/, "");
  if (pattern(path).test(route)) return true;
  const [given, own] = [path.split("/"), route.split("/")];
  return (
    given.length === own.length &&
    own.every((part, i) => part.startsWith(":") || pattern(given[i]).test(part))
  );
}

/** Each call of the harness that names a page, a route, a webhook or a setting that the spec does not have. */
function unknownCalls(ts, program, source, plan) {
  const checker = program.getTypeChecker();
  const parts = partsOf(plan);
  const found = [];
  /** The harness method that a call runs, however the call names it. */
  const methodOf = (call) => {
    const declaration = checker.getResolvedSignature(call)?.declaration;
    const owner = declaration?.parent;
    if (
      owner &&
      ts.isInterfaceDeclaration(owner) &&
      harness.has(owner.name.text)
    )
      return declaration.name?.text;
  };
  const read = sourceReader(ts, checker, source, methodOf);
  const every = [...parts.routes.map(({ path }) => path), ...parts.pages];
  const has = (list) => (list.length ? list.join(", ") : "none");
  for (const call of read.calls) {
    const { arguments: given } = call;
    const method = given.length && methodOf(call);
    if (!method) continue;
    const { line } = source.getLineAndCharacterOfPosition(call.getStart());
    const report = (text) => found.push(`${file}:${line + 1} ${text}`);
    const shown = (text) => JSON.stringify(text.replaceAll(any, "…"));
    /**
     * The paths that this call takes and that do not fit it. When a condition picks the call, as in a helper for pages
     * and actions, a path of another part of the spec goes to another call. One that fits nothing is wrong in each.
     */
    const unfit = (called, fits) => {
      const wrong = called.filter((text) => !fits(text));
      return wrong.length < called.length && read.isChosen(call, given[0])
        ? wrong.filter((text) => !every.some((path) => reaches(text, path)))
        : wrong;
    };
    const missing = (called, list, say) => {
      for (const text of unfit(called, (text) =>
        list.some((route) => reaches(text, route)),
      ))
        report(say(shown(text)));
    };
    switch (method) {
      case "action":
        missing(
          read.texts(given[0]),
          parts.posts,
          (path) =>
            `calls the action ${path}, which the spec does not have. Its actions: ${has(parts.posts)}.`,
        );
        break;
      case "sendFromComponent": {
        const sent = given[1]
          ? read.textsIn(given[1], "method", ["GET"])
          : ["GET"];
        const ownOf = (text) =>
          parts.routes.filter(({ path }) => reaches(text, path));
        // A helper can get the method and the path together, so one method that fits is enough.
        const takes = ({ method }) =>
          sent.some((verb) => pattern(verb).test(method));
        for (const text of unfit(read.texts(given[0]), (text) =>
          ownOf(text).some(takes),
        )) {
          const own = ownOf(text);
          if (!own.length)
            report(
              `calls ${shown(text)}, which is no action or view of the spec. It has: ${has(parts.routes.map(({ path }) => path))}.`,
            );
          else
            report(
              `sends ${sent.join(" or ")} to ${shown(text)}, which takes only ${own[0].method}. Set method in the options.`,
            );
        }
        break;
      }
      case "sendComponent":
        missing(
          read.texts(given[0]),
          parts.pages,
          (path) =>
            `opens the page ${path}, which the spec does not have. Its pages: ${has(parts.pages)}.`,
        );
        break;
      case "sendWebhook": {
        const events = parts.webhooks.map(({ event }) => event);
        for (const event of read.texts(given[0]))
          if (!events.some((own) => pattern(event).test(own)))
            report(
              `sends the webhook ${shown(event)}, which no webhook of the spec receives. Its events: ${has(events)}.`,
            );
        if (given[2])
          missing(
            read.textsIn(given[2], "path"),
            parts.webhooks.map(({ path }) => path),
            (path) =>
              `sends a webhook to ${path}, which is no webhook path of the spec.`,
          );
        break;
      }
      case "sendLifecycle":
        for (const id of read.idsIn(given[1], "settings"))
          if (!parts.settings.some((own) => pattern(id).test(own)))
            report(
              `changes the setting ${shown(id)}, which the spec does not have. Its settings: ${has(parts.settings)}.`,
            );
        break;
    }
  }
  return found;
}

/** Packages whose functions never call world.compared: Node's own, the SDK and the emulator. */
const silentPackages = /^(?:node:|@apet97\/clockify)/;
const ruleLists = ["invariants", "settled", "removed"];

/**
 * The rules of the file that never call world.compared, so the harness could not count them as proved. The search
 * follows each name that a rule uses to its code in this file.
 */
function silentRules(ts, program, source) {
  const checker = program.getTypeChecker();
  const known = new Map();
  const symbolOf = (name) =>
    ts.isShorthandPropertyAssignment(name.parent)
      ? checker.getShorthandAssignmentValueSymbol(name.parent)
      : checker.getSymbolAtLocation(name);
  /** What a name stands for: its code in this file, or true when the code cannot be read and may make the call. */
  const codeOf = (name) =>
    (symbolOf(name)?.declarations ?? []).flatMap((declaration) => {
      if (ts.isBindingElement(declaration))
        return (declaration.propertyName ?? declaration.name).text ===
          "compared"
          ? [true]
          : [];
      const imported = ts.findAncestor(declaration, ts.isImportDeclaration);
      if (imported)
        return silentPackages.test(imported.moduleSpecifier.text) ? [] : [true];
      return declaration.getSourceFile() === source &&
        (ts.isVariableDeclaration(declaration) ||
          ts.isFunctionDeclaration(declaration) ||
          ts.isClassDeclaration(declaration))
        ? [declaration]
        : [];
    });
  /** Whether this code, or the code of a name in it, calls world.compared. */
  function calls(node) {
    if (known.has(node)) return known.get(node);
    // A function that calls itself says no more than the rest of its code.
    known.set(node, false);
    const found = (part) =>
      !ts.isTypeNode(part) &&
      ((ts.isPropertyAccessExpression(part) && part.name.text === "compared") ||
        (ts.isIdentifier(part) &&
          codeOf(part).some((code) => code === true || calls(code))) ||
        Boolean(ts.forEachChild(part, (child) => found(child) || undefined)));
    const result = Boolean(
      ts.forEachChild(node, (child) => found(child) || undefined),
    );
    known.set(node, result);
    return result;
  }
  /** The value of an expression, through a name that this file declares. */
  function valueOf(node) {
    if (wraps(ts, node)) return valueOf(node.expression);
    const [code] = ts.isIdentifier(node) ? codeOf(node) : [];
    return code?.initializer ? valueOf(code.initializer) : node;
  }
  /** Each rule of a list: in place, by its name, or spread into it from another list. */
  const rulesOf = (node) => {
    const list = valueOf(node);
    return ts.isArrayLiteralExpression(list)
      ? list.elements.flatMap((item) =>
          ts.isSpreadElement(item) ? rulesOf(item.expression) : [valueOf(item)],
        )
      : [];
  };
  const rules = new Set();
  source.forEachChild(function visit(node) {
    if (node.name && ruleLists.includes(node.name.text)) {
      if (ts.isPropertyAssignment(node))
        rulesOf(node.initializer).forEach((rule) => rules.add(rule));
      else if (ts.isShorthandPropertyAssignment(node))
        rulesOf(node.name).forEach((rule) => rules.add(rule));
    }
    node.forEachChild(visit);
  });
  return [...rules]
    .filter((rule) => !calls(rule))
    .map((rule) => {
      const { line } = source.getLineAndCharacterOfPosition(rule.getStart());
      const given = ts.isObjectLiteralExpression(rule)
        ? rule.properties.find((item) => item.name?.text === "name")
            ?.initializer
        : ts.isCallExpression(rule) && rule.arguments[0];
      const name = given && ts.isStringLiteralLike(given) ? given.text : "";
      return `${file}:${line + 1} the rule ${JSON.stringify(name || rule.getText().split("\n")[0])}`;
    });
}

/**
 * Load the invariants in a process of their own: their rules, steps and faults (`suite`, absent when they do not load).
 * With the `known` options of a suite, that process also builds each run's emulator, injects each fault and runs the
 * migrations.
 */
async function trial(directory, spec, generated, known) {
  const loader = locate("tsx", directory);
  if (!loader) refuse("E_SPEC_PEER", "tsx", installAdvice("tsx", directory));
  if (!locate(`${testkit}/addon`, directory))
    refuse("E_SPEC_PEER", testkit, installAdvice(testkit, directory));
  // Node resolves links in a path, and the resolver compares its paths with this one.
  const scratch = await realpath(
    await mkdtemp(join(tmpdir(), "clockify-propose-")),
  );
  const [input, output] = ["input.json", "output.json"].map((name) =>
    join(scratch, name),
  );
  try {
    await writeFile(input, JSON.stringify({ directory, spec, known }));
    for (const [name, text] of generated) {
      await mkdir(dirname(join(scratch, name)), { recursive: true });
      await writeFile(join(scratch, name), text);
    }
    const child = spawn(
      process.execPath,
      [
        "--import",
        pathToFileURL(loader.file).href,
        "--import",
        new URL("./invariants-trial-resolve.mjs", import.meta.url).href,
        fileURLToPath(new URL("./invariants-trial.mjs", import.meta.url)),
        input,
        output,
        await realpath(directory),
        scratch,
      ],
      {
        timeout: trialTimeoutMs,
        env: { ...process.env, NO_COLOR: "1" },
        stdio: ["ignore", "ignore", "pipe"],
      },
    );
    let stderr = "";
    child.stderr.on("data", (chunk) => (stderr += chunk));
    const ended = await new Promise((done) => {
      child.on("error", (error) => done(error.message));
      child.on("close", (code, signal) => done(signal ?? `code ${code}`));
    });
    const written = await readFile(output, "utf8").catch(() => undefined);
    if (written) return JSON.parse(written);
    return {
      findings: [
        {
          code: "E_INVARIANTS_LOAD",
          message: `${file} did not load and answer in ${trialTimeoutMs / 1000} seconds (${ended}). ${stderr.trim().split("\n").slice(-3).join(" ")}`,
        },
      ],
    };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/**
 * The rules, steps and faults of the loaded invariants (`suite`), or why they do not load (`findings`). `checkedInvariants`
 * gives the same suite.
 */
export const loadInvariants = (directory, plan) =>
  trial(directory, plan.spec, generatedFiles(directory, plan));

/**
 * The loaded invariants (`suite`), and everything about them and the migrations that a later step would refuse, without
 * generated code (`findings`).
 */
export async function checkedInvariants(ts, directory, plan) {
  const generated = generatedFiles(directory, plan);
  const { program, source, names } = programOf(ts, directory, generated);
  const errors = typeErrors(ts, program, source);
  const known = knownOptions(ts, program, names);
  const findings = [
    ...errors.map((message) => ({
      code: "E_INVARIANTS_TYPES",
      message,
    })),
    // A type error makes the rules that read the types guess.
    ...(errors.length ? [] : await lintErrors(directory, program, source)).map(
      (message) => ({ code: "E_INVARIANTS_LINT", message }),
    ),
    ...timeTexts(ts, program, source).map((message) => ({
      code: "E_TIME_TEXT",
      message,
    })),
    ...uncoveredImports(ts, source).map((message) => ({
      code: "E_INVARIANTS_IMPORT",
      message,
    })),
    ...unknownCalls(ts, program, source, plan).map((message) => ({
      code: "E_INVARIANTS_UNKNOWN_PART",
      message: `${message} Correct the name, or add the part to addon.spec.json.`,
    })),
    ...silentRules(ts, program, source).map((rule) => ({
      code: "E_INVARIANTS_NOT_COMPARED",
      message: `${rule} never says what it compared, so a run without a matching record would count as proved. Call world.compared(records.length, "the record that the rule needs") in its check.`,
    })),
  ];
  const loaded = await trial(directory, plan.spec, generated, known);
  return {
    suite: loaded.suite,
    findings: [...findings, ...loaded.findings],
  };
}
