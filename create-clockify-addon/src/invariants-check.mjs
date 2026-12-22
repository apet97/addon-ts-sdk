import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { locate, sdk } from "./compile.mjs";
import { tsconfig } from "./project.mjs";
import { refuse } from "./schema.mjs";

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
/** The harness interfaces whose calls name a part of the add-on. A project's own function of the same name is none. */
const harness = new Set([
  "InvariantWorld",
  "InvariantEmulator",
  "AddonEmulator",
]);
/** Any text, in a pattern of a string that the source shows only in part. */
const any = "\u0000";

/** The TypeScript program of the invariants, with the option names that the harness and the emulator know. */
function programOf(ts, directory) {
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
  const host = ts.createCompilerHost(settings);
  const bases = [target, creator, resolve("package.json")];
  const { getSourceFile, fileExists, readFile: readText } = host;
  host.fileExists = (name) => name === names || fileExists(name);
  host.readFile = (name) => (name === names ? known : readText(name));
  host.getSourceFile = (name, version, ...rest) =>
    name === names
      ? ts.createSourceFile(name, known, version, true)
      : getSourceFile(name, version, ...rest);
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
          undefined,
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

/** The type errors of the invariants file, each as one line. */
function typeErrors(ts, program, source) {
  const found = [
    ...program.getSyntacticDiagnostics(source),
    ...program.getSemanticDiagnostics(source),
  ];
  const lines = found.slice(0, shownDiagnostics).map((diagnostic) => {
    const { line } = source.getLineAndCharacterOfPosition(diagnostic.start);
    return `${file}:${line + 1} TS${diagnostic.code} ${ts.flattenDiagnosticMessageText(diagnostic.messageText, " ")}`;
  });
  const rest = found.length - lines.length;
  return rest > 0 ? [...lines, `and ${rest} more`] : lines;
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
    routes: routes.map((r) => r.path),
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

/** Each field of a managed settings form, with the tab and the group that hold it. */
export function settingFields(settings) {
  return settings.tabs.flatMap((tab) => [
    ...(tab.settings ?? []).map((field) => ({ field, tab })),
    ...(tab.groups ?? []).flatMap((group) =>
      (group.settings ?? []).map((field) => ({ field, tab, group })),
    ),
  ]);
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
  const calls = [];
  source.forEachChild(function visit(node) {
    if (ts.isCallExpression(node)) calls.push(node);
    node.forEachChild(visit);
  });
  const declarationOf = (node) => {
    const symbol = checker.getSymbolAtLocation(node);
    return symbol?.valueDeclaration ?? symbol?.declarations?.[0];
  };
  /** The texts that an expression can hold, with `any` for a part that the source does not show. */
  function texts(node, seen = new Set()) {
    if (!node || seen.has(node)) return [any];
    seen.add(node);
    if (ts.isStringLiteralLike(node)) return [node.text];
    if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node))
      return texts(node.expression, seen);
    if (ts.isConditionalExpression(node))
      return [...texts(node.whenTrue, seen), ...texts(node.whenFalse, seen)];
    if (ts.isTemplateExpression(node))
      return node.templateSpans.reduce(
        (heads, span) =>
          heads.flatMap((head) =>
            texts(span.expression, new Set(seen)).map(
              (value) => head + value + span.literal.text,
            ),
          ),
        [node.head.text],
      );
    const type = checker.getTypeAtLocation(node);
    const options = type.isUnion() ? type.types : [type];
    if (options.every((option) => option.isStringLiteral()))
      return options.map((option) => option.value);
    if (!ts.isIdentifier(node)) return [any];
    const declaration = declarationOf(node);
    if (!declaration) return [any];
    if (ts.isVariableDeclaration(declaration))
      return texts(declaration.initializer, seen);
    // A path that a helper of the file gets: what each of its callers passes.
    if (ts.isParameter(declaration)) {
      const index = declaration.parent.parameters.indexOf(declaration);
      const passed = calls
        .filter(
          (call) =>
            checker.getResolvedSignature(call)?.declaration ===
            declaration.parent,
        )
        .map((call) => call.arguments[index] ?? declaration.initializer);
      return passed.length
        ? passed.flatMap((argument) => texts(argument, new Set(seen)))
        : [any];
    }
    return [any];
  }
  const property = (node, name) =>
    node && ts.isObjectLiteralExpression(node)
      ? node.properties.find(
          (item) =>
            ts.isPropertyAssignment(item) && item.name.getText() === name,
        )?.initializer
      : undefined;
  const has = (list) => (list.length ? list.join(", ") : "none");
  for (const call of calls) {
    const { expression, arguments: given } = call;
    if (!ts.isPropertyAccessExpression(expression) || !given.length) continue;
    const owner = declarationOf(expression.name)?.parent;
    if (!owner || !ts.isInterfaceDeclaration(owner)) continue;
    if (!harness.has(owner.name.text)) continue;
    const { line } = source.getLineAndCharacterOfPosition(call.getStart());
    const report = (text) => found.push(`${file}:${line + 1} ${text}`);
    const shown = (text) => JSON.stringify(text.replaceAll(any, "…"));
    const missing = (node, list, say) => {
      for (const text of new Set(texts(node)))
        if (!list.some((route) => reaches(text, route)))
          report(say(shown(text)));
    };
    switch (expression.name.text) {
      case "action":
        missing(
          given[0],
          parts.posts,
          (path) =>
            `calls the action ${path}, which the spec does not have. Its actions: ${has(parts.posts)}.`,
        );
        break;
      case "sendFromComponent":
        missing(
          given[0],
          parts.routes,
          (path) =>
            `calls ${path}, which is no action or view of the spec. It has: ${has(parts.routes)}.`,
        );
        break;
      case "sendComponent":
        missing(
          given[0],
          parts.pages,
          (path) =>
            `opens the page ${path}, which the spec does not have. Its pages: ${has(parts.pages)}.`,
        );
        break;
      case "sendWebhook": {
        const events = parts.webhooks.map(({ event }) => event);
        for (const event of new Set(texts(given[0])))
          if (!events.some((own) => pattern(event).test(own)))
            report(
              `sends the webhook ${shown(event)}, which no webhook of the spec receives. Its events: ${has(events)}.`,
            );
        const path = property(given[2], "path");
        if (path)
          missing(
            path,
            parts.webhooks.map((hook) => hook.path),
            (text) =>
              `sends a webhook to ${text}, which is no webhook path of the spec.`,
          );
        break;
      }
      case "sendLifecycle": {
        const list = property(given[1], "settings");
        for (const item of list && ts.isArrayLiteralExpression(list)
          ? list.elements
          : [])
          for (const id of property(item, "id")
            ? new Set(texts(property(item, "id")))
            : [])
            if (!parts.settings.some((own) => pattern(id).test(own)))
              report(
                `changes the setting ${shown(id)}, which the spec does not have. Its settings: ${has(parts.settings)}.`,
              );
        break;
      }
    }
  }
  return found;
}

/** Load the invariants in a process of their own, build each run's emulator, inject each fault and run the migrations. */
async function trial(directory, spec, known) {
  const loader = locate("tsx", directory);
  if (!loader)
    refuse(
      "E_SPEC_PEER",
      "tsx",
      "Install tsx in the project to load the invariants.",
    );
  if (!locate(`${testkit}/addon`, directory))
    refuse(
      "E_SPEC_PEER",
      testkit,
      "Install the testkit in the project to check the invariants' options.",
    );
  const scratch = await mkdtemp(join(tmpdir(), "clockify-propose-"));
  const [input, output] = ["input.json", "output.json"].map((name) =>
    join(scratch, name),
  );
  try {
    await writeFile(input, JSON.stringify({ directory, spec, known }));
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
      ],
      {
        cwd: directory,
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
    return [
      {
        code: "E_INVARIANTS_LOAD",
        message: `${file} did not load and answer in ${trialTimeoutMs / 1000} seconds (${ended}). ${stderr.trim().split("\n").slice(-3).join(" ")}`,
      },
    ];
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/** Everything about the invariants and the migrations that a later step would refuse, without generated code. */
export async function invariantFindings(ts, directory, plan) {
  const { program, source, names } = programOf(ts, directory);
  const errors = typeErrors(ts, program, source);
  const known = knownOptions(ts, program, names);
  return [
    ...errors.map((message) => ({
      code: "E_INVARIANTS_TYPES",
      message: `${message} The invariants test compiles this file. Correct the type.`,
    })),
    ...unknownCalls(ts, program, source, plan).map((message) => ({
      code: "E_INVARIANTS_UNKNOWN_PART",
      message: `${message} Correct the name, or add the part to addon.spec.json.`,
    })),
    ...(await trial(directory, plan.spec, known)),
  ];
}
