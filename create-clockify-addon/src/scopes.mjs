import { realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve, sep } from "node:path";
import { format } from "prettier";
import {
  client,
  compileSpec,
  helperManifest,
  helpersFor,
  packageAround,
  peer,
  sdk,
} from "./compile.mjs";
import { decisionPoints } from "./decisions.mjs";
import { project } from "./project.mjs";
import { isChoice, resourceFlow } from "./resource-flow.mjs";
import { refuse } from "./schema.mjs";

const handlers = "src/handlers/";

/** The argument that holds the time zone in each day helper of the kit and of the client. */
const zoneArgument = { days: 2, dayWindow: 2, startOfDayIn: 1, localPeriod: 1 };
/** What a handler does when its code shows one reading of a decision, for the finding. */
const readings = {
  "period.timeZone": {
    viewer: "reads a period in the viewer's time zone",
    fixed: "reads a period in a time zone written in the code",
  },
};

/** Parentheses, a cast or a non-null assertion around an expression. */
const wraps = (ts, node) =>
  ts.isParenthesizedExpression(node) ||
  ts.isAsExpression(node) ||
  ts.isTypeAssertionExpression(node) ||
  ts.isNonNullExpression(node) ||
  (ts.isSatisfiesExpression && ts.isSatisfiesExpression(node));

/** Strip parentheses, casts and non-null assertions, so `(ctx.clockify as any).x.y` still resolves. */
function bare(ts, node) {
  while (wraps(ts, node)) node = node.expression;
  return node;
}

function loadTypeScript(directory) {
  for (const base of [join(directory, "package.json"), import.meta.url]) {
    try {
      return createRequire(base)("typescript");
    } catch (error) {
      if (error.code !== "MODULE_NOT_FOUND") throw error;
    }
  }
}

/**
 * Find the Clockify operations that code in src reaches, through helpers, aliases and casts.
 * Walks the TypeScript program from a node and follows each declaration in src that it references. A call of
 * a function from a package counts as the operations that the package's helper-operations.json lists for it.
 * With `library`, src is a helper package itself: a function parameter can hold the client, typed by shape,
 * and an operation reached only inside a branch is one the code may call.
 */
function analyse(ts, directory, catalog, library = false) {
  const config = ts.getParsedCommandLineOfConfigFile(
    join(directory, "tsconfig.json"),
    {},
    { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {} },
  );
  const src = resolve(directory, "src") + sep;
  const options = { ...config?.options, noEmit: true };
  const located = (name) =>
    ts.resolveModuleName(name, join(src, "index.ts"), options, ts.sys)
      .resolvedModule;
  // Without the SDK's types every client call is untyped, so the check could prove nothing.
  const types = library || located(sdk + "/define");
  const scopes = located(client + "/addon-scopes");
  if (!types || !scopes) return;
  const sdkPackage = packageAround(
    realpathSync(scopes.resolvedFileName),
    client,
  );
  if (!sdkPackage)
    refuse("E_SPEC_PEER", client, `Install ${client} in the project.`);
  const sdkRoot = sdkPackage.folder + sep;
  const manifests = new Map();
  /** The helper manifest that a package exports, found as the project resolves the package. */
  const manifestOf = (name) => {
    if (!manifests.has(name))
      manifests.set(name, helperManifest(name, directory));
    return manifests.get(name);
  };
  // Without it a helper's calls are invisible, and so is the list of operations with a wall-clock window.
  const sdkManifest =
    manifestOf(client) ??
    refuse(
      "E_SPEC_PEER",
      `${client}/helper-operations.json`,
      `This build of ${client} does not say which operations its helpers call. Install a build that exports helper-operations.json.`,
    );
  const windows = library ? {} : (sdkManifest.wallClockWindows ?? {});
  const program = ts.createProgram({
    rootNames: (config?.fileNames ?? []).filter((name) =>
      resolve(name).startsWith(src),
    ),
    options,
  });
  const checker = program.getTypeChecker();
  const known = new Set(catalog.map((row) => row.operation));
  const resources = new Set(
    [...known].map((operation) => operation.split(".")[0]),
  );
  const methods = new Set(
    [...known].map((operation) => operation.split(".")[1]),
  );
  const own = (node) => {
    const file = resolve(node.getSourceFile().fileName);
    return file.startsWith(src) && !node.getSourceFile().isDeclarationFile;
  };
  const where = (node) => {
    const file = node.getSourceFile();
    const { line } = file.getLineAndCharacterOfPosition(node.getStart());
    return `${relative(directory, file.fileName).split(sep).join("/")}:${line + 1}`;
  };
  const isClientFn = (type) =>
    type.getCallSignatures().length > 0 &&
    (type.symbol?.declarations ?? []).some((declaration) =>
      resolve(declaration.getSourceFile().fileName).startsWith(sdkRoot),
    );
  const member = (type, name, node) => {
    const property = type?.getProperty(name);
    return property && checker.getTypeOfSymbolAtLocation(property, node);
  };
  const isResource = (type, node) =>
    type
      .getProperties()
      .some((property) =>
        isClientFn(checker.getTypeOfSymbolAtLocation(property, node)),
      );
  /** Whether a type is a resource of the client: its own type, `Pick` and such of it, or a choice of several. */
  const isClientResource = (type, node) =>
    type.isUnion()
      ? type.types.some((part) => isClientResource(part, node))
      : type
          .getProperties()
          .some(
            (property) =>
              methods.has(property.name) &&
              isClientFn(checker.getTypeOfSymbolAtLocation(property, node)),
          ) &&
        ((type.symbol?.declarations ?? []).some((declaration) =>
          [sdk, client].includes(
            packageOf(declaration.getSourceFile().fileName),
          ),
        ) ||
          (type.aliasTypeArguments ?? []).some((part) =>
            isClientResource(part, node),
          ));
  /** The key of `value.key` and `value["key"]`. */
  const keyOf = (node) =>
    ts.isPropertyAccessExpression(node)
      ? node.name.text
      : ts.isElementAccessExpression(node) &&
          ts.isStringLiteralLike(node.argumentExpression)
        ? node.argumentExpression.text
        : undefined;
  /** The key that an element of an object pattern reads. */
  const patternKey = ({ propertyName, name }) =>
    propertyName && ts.isStringLiteralLike(propertyName)
      ? propertyName.text
      : (propertyName ?? name).getText();
  /** The resources that the current walk passes to functions of the project. */
  let flow;
  /**
   * The resources that an expression can hold: the name and type of each one that the code names, and whether it can
   * hold one that the code does not name.
   */
  function resourcesOf(input, seen = new Set()) {
    const node = bare(ts, input);
    const both = (one, other) => {
      const [a, b] = [resourcesOf(one, seen), resourcesOf(other, seen)];
      return {
        named: [...a.named, ...b.named],
        unnamed: a.unnamed || b.unnamed,
      };
    };
    if (ts.isConditionalExpression(node))
      return both(node.whenTrue, node.whenFalse);
    if (ts.isBinaryExpression(node) && isChoice(ts, node))
      return both(node.left, node.right);
    const unnamed = () => ({
      named: [],
      unnamed:
        !library && isClientResource(checker.getTypeAtLocation(node), node),
    });
    const one = (name, type) =>
      library || resources.has(name)
        ? { named: [{ name, type }], unnamed: false }
        : unnamed();
    const key = keyOf(node);
    if (key !== undefined) {
      const type = member(
        checker.getTypeAtLocation(bare(ts, node.expression)),
        key,
        node,
      );
      if (type && isResource(type, node)) return one(key, type);
      // A cast or a narrower type hides the resource. The name still says which operation runs.
      return isWorkspace(node.expression) ? one(key) : unnamed();
    }
    if (!ts.isIdentifier(node)) return unnamed();
    if (seen.has(node)) return { named: [], unnamed: false };
    seen.add(node);
    const declaration = declarationOf(node);
    if (!declaration) return unnamed();
    const type = checker.getTypeAtLocation(node);
    const typed = isResource(type, node);
    const from = declaration.initializer
      ? resourcesOf(declaration.initializer, seen)
      : { named: [], unnamed: false };
    const named = (list) =>
      list.map(({ name }) => ({ name, type: typed ? type : undefined }));
    // The type of a parameter can describe the resource by shape. The calls say which resource it is.
    if (ts.isParameter(declaration))
      return {
        named: named([
          ...flow.names(declaration).map((name) => ({ name })),
          ...from.named,
        ]),
        unnamed:
          from.unnamed ||
          (!flow.isBound(declaration) &&
            !from.named.length &&
            unnamed().unnamed),
      };
    if (
      ts.isBindingElement(declaration) &&
      ts.isObjectBindingPattern(declaration.parent) &&
      !declaration.dotDotDotToken
    ) {
      const source = declaration.parent.parent.initializer;
      return typed || (!library && source && isWorkspace(source))
        ? one(patternKey(declaration), typed ? type : undefined)
        : unnamed();
    }
    if (
      ts.isVariableDeclaration(declaration) &&
      (typed || !library) &&
      (from.named.length || from.unnamed)
    )
      return { named: named(from.named), unnamed: from.unnamed };
    return unnamed();
  }
  /** The declaration of the variable, parameter or pattern element that a name stands for. */
  function declarationOf(name) {
    const symbol = ts.isShorthandPropertyAssignment(name.parent)
      ? checker.getShorthandAssignmentValueSymbol(name.parent)
      : checker.getSymbolAtLocation(name);
    return symbol?.valueDeclaration ?? symbol?.declarations?.[0];
  }
  function isWorkspace(node) {
    const target = bare(ts, node);
    const type = checker.getTypeAtLocation(target);
    const declaration = ts.isIdentifier(target)
      ? declarationOf(target)
      : undefined;
    return (
      /\bBridgeWorkspace</.test(checker.typeToString(type)) ||
      type
        .getProperties()
        .some((property) =>
          isResource(checker.getTypeOfSymbolAtLocation(property, node), node),
        ) ||
      (declaration !== undefined &&
        ts.isParameter(declaration) &&
        (library || flow.isClient(declaration)))
    );
  }
  const packages = new Map();
  /** The name of the package that holds a file. */
  const packageOf = (file) => {
    const folder = dirname(file);
    if (!packages.has(folder)) packages.set(folder, packageAround(file)?.name);
    return packages.get(folder);
  };
  /** What the manifest of a function's package lists for it, or undefined. */
  function helper(declaration) {
    const name = declaration.name ?? declaration.parent?.name;
    if (!name || !ts.isIdentifier(name)) return;
    const from = packageOf(declaration.getSourceFile().fileName);
    const helpers = from && manifestOf(from)?.helpers;
    return helpers && Object.hasOwn(helpers, name.text)
      ? helpers[name.text]
      : undefined;
  }
  /** Whether a node runs only for some inputs: inside a branch of `if`, `switch`, `?:`, `&&`, `||` or `??`. */
  function inBranch(node) {
    for (let child = node; child.parent; child = child.parent) {
      const parent = child.parent;
      if (
        (ts.isIfStatement(parent) && child !== parent.expression) ||
        (ts.isConditionalExpression(parent) && child !== parent.condition) ||
        ts.isCaseClause(parent) ||
        ts.isDefaultClause(parent) ||
        (ts.isBinaryExpression(parent) &&
          child === parent.right &&
          isChoice(ts, parent))
      )
        return true;
    }
    return false;
  }
  /** The keys that a spread adds: those of its type, or `undefined` when the type can hold any key. */
  function spreadKeys(expression) {
    const type = checker.getTypeAtLocation(expression);
    const keys = [];
    for (const part of type.isUnion() ? type.types : [type]) {
      if (part.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null)) continue;
      if (
        !(part.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection)) ||
        checker.getIndexInfosOfType(part).length
      )
        return [undefined];
      for (const property of checker.getPropertiesOfType(part))
        keys.push(property.name);
    }
    return keys;
  }
  /**
   * The request keys of a direct call, or undefined when the code does not show the request. The request is the
   * call's first argument. When a pager of the kit or the SDK gets the operation as a value, as in
   * `listAll(ctx.clockify.timeEntries.listForUser, { userId })`, the request is the argument after it. A call
   * without a request has no keys. A computed key is `undefined` in the list, since it can be any key.
   */
  function requestKeys(access) {
    let callee = access;
    while (wraps(ts, callee.parent)) callee = callee.parent;
    const call = callee.parent;
    if (!ts.isCallExpression(call)) return;
    let argument = call.arguments[0];
    if (call.expression !== callee) {
      const pager = checker.getResolvedSignature(call)?.declaration;
      const from = pager && packageOf(pager.getSourceFile().fileName);
      if (!from || !manifestOf(from)) return;
      argument = call.arguments[call.arguments.indexOf(callee) + 1];
    }
    if (!argument) return [];
    const request = bare(ts, argument);
    if (!ts.isObjectLiteralExpression(request)) return;
    return request.properties.flatMap((property) =>
      ts.isSpreadAssignment(property)
        ? spreadKeys(property.expression)
        : property.name &&
            (ts.isIdentifier(property.name) ||
              ts.isStringLiteralLike(property.name))
          ? [property.name.text]
          : [undefined],
    );
  }
  /** The reason in a `// <tag>: <reason>` comment on the line above a node or above its statement. */
  function escapeReason(node, tag) {
    const file = node.getSourceFile();
    const starts = file.getLineStarts();
    let statement = node;
    while (statement.parent && !ts.isStatement(statement))
      statement = statement.parent;
    for (const start of [node.getStart(), statement.getStart()]) {
      const { line } = file.getLineAndCharacterOfPosition(start);
      const above = file.text.slice(starts[line - 1] ?? 0, starts[line]);
      const found = /^\s*\/\/\s*([\w-]+):(.*)$/.exec(above.trimEnd());
      if (found?.[1] === tag) return found[2].trim();
    }
  }
  /** Whether a name is the built-in one, not a declaration of the project. */
  const builtIn = (node, name) =>
    ts.isIdentifier(node) &&
    node.text === name &&
    !(checker.getSymbolAtLocation(node)?.declarations ?? []).some(own);
  /** How a node reads the process's own clock, if it does: `Date.now`, `new Date()` or `performance.timeOrigin`. */
  function clockRead(node) {
    if (ts.isNewExpression(node))
      return builtIn(node.expression, "Date") && !node.arguments?.length
        ? "new Date()"
        : undefined;
    if (!ts.isPropertyAccessExpression(node)) return;
    if (builtIn(node.expression, "Date") && node.name.text === "now")
      return "Date.now()";
    // A duration from performance.now() alone is no date. Its origin makes it one.
    if (
      builtIn(node.expression, "performance") &&
      node.name.text === "timeOrigin"
    )
      return "performance.timeOrigin";
  }

  /**
   * The reading of a decision that a call of a kit or client helper shows, or undefined when the call shows
   * none. `ctx.days` without a zone and `ctx.timeZone` are the viewer's zone. A zone written as text, and
   * `dayWindow` without a zone (UTC), are a fixed zone.
   */
  function readingOf(call, declaration) {
    const name =
      declaration.name && ts.isIdentifier(declaration.name)
        ? declaration.name.text
        : undefined;
    const from = packageOf(declaration.getSourceFile().fileName);
    if (from !== sdk && from !== client) return;
    const property = (argument, key) => {
      const object = argument && bare(ts, argument);
      return object && ts.isObjectLiteralExpression(object)
        ? object.properties.find(
            (item) =>
              ts.isPropertyAssignment(item) && item.name.getText() === key,
          )?.initializer
        : undefined;
    };
    if (!Object.hasOwn(zoneArgument, name ?? "")) return;
    const decision = "period.timeZone";
    const argument = call.arguments[zoneArgument[name]];
    const given =
      name === "localPeriod" ? property(argument, "timeZone") : argument;
    if (!given) {
      if (name === "days")
        return {
          decision,
          reading: "viewer",
          how: "ctx.days without a time zone",
        };
      if (name === "dayWindow")
        return {
          decision,
          reading: "fixed",
          how: "dayWindow without a time zone, which is UTC",
        };
      return;
    }
    const zone = bare(ts, given);
    if (ts.isStringLiteralLike(zone))
      return { decision, reading: "fixed", how: `${name} with "${zone.text}"` };
    if (
      ts.isPropertyAccessExpression(zone) &&
      zone.name.text === "timeZone" &&
      (checker.getSymbolAtLocation(zone.name)?.declarations ?? []).some(
        (item) => packageOf(item.getSourceFile().fileName) === sdk,
      )
    )
      return { decision, reading: "viewer", how: `${name} with ctx.timeZone` };
  }

  const memo = new Map();
  function walk(root) {
    const calls = [];
    const dynamic = [];
    const raw = [];
    const shown = [];
    const clocks = [];
    /** What the code does with each resource that the walk cannot name, by its node. */
    const unfollowed = new Map();
    /** The names of the resources that go where the walk does not follow them, by the node. */
    const left = new Map();
    flow = resourceFlow(ts, checker, own, (node) => bare(ts, node));
    /** Each walked declaration, and whether it was reached only inside a branch. */
    const visited = new Map();
    const queue = [[root, false]];
    let branch = false;
    const add = (operation, node, may = false) => {
      if (known.has(operation))
        calls.push({
          operation,
          at: where(node),
          may: may || (library && (branch || inBranch(node))),
        });
    };
    /** A call that project code makes itself, which sends a time window unless its request shows none. */
    const direct = (operation, node) => {
      add(operation, node);
      if (!Object.hasOwn(windows, operation)) return;
      const keys = requestKeys(node);
      const window = keys?.includes("start") || keys?.includes("end");
      if (keys && !window && !keys.includes(undefined)) return;
      raw.push({
        operation,
        at: where(node),
        window: Boolean(window),
        reason: escapeReason(node, "raw-time-window"),
      });
    };
    const follow = (identifier) => {
      let symbol = checker.getSymbolAtLocation(identifier);
      if (symbol && symbol.flags & ts.SymbolFlags.Alias)
        symbol = checker.getAliasedSymbol(symbol);
      for (const declaration of symbol?.declarations ?? []) {
        if (!own(declaration) || visited.get(declaration) === false) continue;
        // `lib` in `lib.budgetsOf` stands for one function of its module, which the walk follows by its own name.
        if (
          ts.isSourceFile(declaration) &&
          (ts.isNamespaceImport(identifier.parent) ||
            (ts.isPropertyAccessExpression(identifier.parent) &&
              identifier.parent.expression === identifier))
        )
          continue;
        const target =
          ts.isBindingElement(declaration) ||
          ts.isParameter(declaration) ||
          ts.isImportSpecifier(declaration) ||
          ts.isImportClause(declaration)
            ? undefined
            : declaration;
        if (target)
          queue.push([target, library && (branch || inBranch(identifier))]);
      }
    };
    /** Walk the function of a parameter again when a later call passes it another resource. */
    const again = (parameter) => {
      let node = parameter.parent;
      while (node && !visited.has(node)) node = node.parent;
      if (!node) return;
      queue.push([node, visited.get(node)]);
      visited.delete(node);
    };
    /** Each operation that a destructured resource gives a name, as in `const { list } = ctx.clockify.tasks`. */
    const destructured = (pattern, held) => {
      for (const element of pattern.elements)
        for (const { name } of held)
          direct(`${name}.${patternKey(element)}`, element);
    };
    const visit = (node) => {
      unfollowed.delete(node);
      const read = clockRead(node);
      if (read)
        clocks.push({
          read,
          at: where(node),
          reason: escapeReason(node, "raw-clock"),
        });
      const key = keyOf(node);
      if (key !== undefined) {
        const held = resourcesOf(node.expression);
        for (const { name, type } of held.named)
          if (!type || isClientFn(member(type, key, node) ?? type))
            direct(`${name}.${key}`, node);
        if (held.unnamed && methods.has(key))
          unfollowed.set(node, `uses ${key} of`);
      } else if (ts.isElementAccessExpression(node)) {
        const target = bare(ts, node.expression);
        const { named, unnamed } = resourcesOf(target);
        if (
          !ts.isNumericLiteral(node.argumentExpression) &&
          (isWorkspace(target) || named.length || unnamed)
        )
          dynamic.push(where(node));
      } else if (
        ts.isVariableDeclaration(node) &&
        ts.isObjectBindingPattern(node.name) &&
        node.initializer
      ) {
        const { named, unnamed } = resourcesOf(node.initializer);
        destructured(node.name, named);
        if (unnamed) unfollowed.set(node, `uses ${node.name.getText()} of`);
      } else if (ts.isParameter(node) && ts.isObjectBindingPattern(node.name)) {
        destructured(
          node.name,
          flow.names(node).map((name) => ({ name })),
        );
        if (
          !library &&
          !flow.isBound(node) &&
          isClientResource(checker.getTypeAtLocation(node.name), node)
        )
          unfollowed.set(node, `uses ${node.name.getText()} of`);
      } else if (
        ts.isBindingElement(node) &&
        ts.isObjectBindingPattern(node.name) &&
        resources.has(patternKey(node)) &&
        isResource(checker.getTypeAtLocation(node.name), node)
      ) {
        destructured(node.name, [{ name: patternKey(node) }]);
      }
      if (ts.isNewExpression(node) || ts.isCallExpression(node)) {
        const { gained, unnamed } = flow.pass(node, resourcesOf, isWorkspace);
        gained.forEach(again);
        if (unnamed) unfollowed.set(node, "passes");
      }
      left.delete(node);
      if (
        !library &&
        (key !== undefined || ts.isIdentifier(node)) &&
        flow.leaves(node)
      )
        left.set(node, resourcesOf(node).named);
      if (ts.isCallExpression(node)) {
        const declaration = checker.getResolvedSignature(node)?.declaration;
        const called = declaration && !own(declaration) && helper(declaration);
        if (called) {
          for (const operation of called.uses) add(operation, node);
          for (const operation of called.mayUse ?? [])
            add(operation, node, true);
        }
        const reading =
          declaration && !own(declaration) && readingOf(node, declaration);
        if (reading) shown.push({ ...reading, at: where(node) });
      }
      if (ts.isIdentifier(node)) follow(node);
      ts.forEachChild(node, visit);
    };
    while (queue.length) {
      const [node, optional] = queue.pop();
      if (visited.has(node) && (optional || !visited.get(node))) continue;
      visited.set(node, optional);
      branch = optional;
      visit(node);
    }
    for (const call of flow.untypedCalls()) unfollowed.set(call, "passes");
    return {
      calls,
      dynamic,
      raw,
      clocks,
      shown,
      unfollowed: [...unfollowed].map(([node, what]) => ({
        what,
        at: where(node),
      })),
      left: [...left].flatMap(([node, held]) =>
        held.map(({ name }) => ({ name, at: where(node) })),
      ),
    };
  }
  return {
    program,
    checker,
    walk,
    /** The helper manifests that name a helper for an operation: the kit's, then the client's. */
    manifests: [!library && manifestOf(sdk), sdkManifest],
    reach(name) {
      if (!memo.has(name)) {
        const file = program.getSourceFile(join(directory, name));
        memo.set(name, file ? walk(file) : undefined);
      }
      return memo.get(name);
    },
  };
}

/**
 * Compare the Clockify calls that the code makes with the operations and scopes that the spec declares.
 * The result proves the scopes minimal and complete, or lists each finding with a code and a location.
 * A direct call of an operation whose time window Clockify reads on the caller's clock is a finding too,
 * unless a `// raw-time-window: <reason>` comment above it accepts it. So is a read of the process's own clock
 * (`Date.now()`, `new Date()` without an argument, `performance.timeOrigin`) in the code a handler reaches, unless a
 * `// raw-clock: <reason>` comment above it accepts it. The result lists the accepted ones as escapes.
 * A call that shows another reading than the spec's `decisions` block records is a finding as well.
 */
export async function checkAddonScopes(options = {}) {
  const directory = resolve(options.directory ?? ".");
  const ts = loadTypeScript(directory);
  if (!ts && options.optional) return;
  if (!ts)
    refuse(
      "E_SCOPE_CHECK_UNAVAILABLE",
      directory,
      "Install typescript in the project to check its Clockify calls.",
    );
  const spec = JSON.parse(
    await readFile(join(directory, "addon.spec.json"), "utf8"),
  );
  const catalog = peer(
    client + "/addon-scopes",
    directory,
  ).ADDON_SCOPE_OPERATIONS;
  const plan = compileSpec(spec, {
    directory,
    source: directory,
    operations: catalog,
  });
  const rows = new Map(catalog.map((row) => [row.operation, row]));
  const analysis = analyse(ts, directory, catalog);
  if (!analysis) {
    if (options.optional) return;
    refuse(
      "E_SCOPE_CHECK_UNAVAILABLE",
      directory,
      `TypeScript cannot resolve ${sdk} and ${client} from src. Run npm install.`,
    );
  }
  const findings = [];
  const escapes = [];
  const slots = {};
  const used = new Map();
  /** The places of the direct time-window calls and clock reads already reported, since handlers share code. */
  const reported = new Set();
  /** A link page and its submit handler share one uses list, so they are checked together. */
  const groups = new Map();
  /** Operations that only unimplemented generated stubs declare. */
  const pending = new Set();
  /** Operations that a call which the check cannot follow can be. Their scopes are not reported as unused. */
  const unproven = new Set();
  for (const slot of plan.slots) {
    if (slot.start) continue;
    const id =
      slot.type === "LinkSubmit" ? slot.id.replace(/\.submit$/, "") : slot.id;
    const group = groups.get(id) ?? { files: [], declared: new Set() };
    group.files.push(handlers + slot.id + ".ts");
    for (const operation of slot.uses) group.declared.add(operation);
    groups.set(id, group);
  }
  const stubs = project(plan, {});
  const isStub = async (file) => {
    const text = await readFile(join(directory, file), "utf8").catch(() => "");
    return (
      Object.hasOwn(stubs, file) &&
      text === (await format(stubs[file], { filepath: file }))
    );
  };
  for (const [id, group] of groups) {
    const declared = [...group.declared].sort();
    const stub = (await Promise.all(group.files.map(isStub))).every(Boolean);
    const called = new Map();
    /** Operations that a called helper uses only for some arguments. */
    const optional = new Map();
    const dynamic = new Set();
    /** What the code does with a resource that the check cannot name, by its place. */
    const unfollowed = new Map();
    /** The first place where each resource goes out of the check's sight. */
    const left = new Map();
    const raw = [];
    const shown = [];
    const clocks = [];
    for (const file of group.files) {
      const found = analysis.reach(file);
      for (const { operation, at, may } of found?.calls ?? []) {
        const calls = may ? optional : called;
        if (!calls.has(operation)) calls.set(operation, at);
      }
      for (const at of found?.dynamic ?? []) dynamic.add(at);
      for (const { what, at } of found?.unfollowed ?? [])
        unfollowed.set(at, what);
      for (const { name, at } of found?.left ?? [])
        if (!left.has(name)) left.set(name, at);
      for (const call of found?.raw ?? []) {
        if (reported.has(call.at)) continue;
        reported.add(call.at);
        raw.push(call);
      }
      for (const call of found?.shown ?? []) {
        const place = `${call.decision} ${call.at}`;
        if (reported.has(place)) continue;
        reported.add(place);
        shown.push(call);
      }
      for (const clock of found?.clocks ?? []) {
        if (reported.has(clock.at + clock.read)) continue;
        reported.add(clock.at + clock.read);
        clocks.push(clock);
      }
    }
    // Such an operation counts as called when the spec lists it, and is not asked for when it does not.
    for (const [operation, at] of optional)
      if (declared.includes(operation) && !called.has(operation))
        called.set(operation, at);
    for (const [operation, at] of called) {
      if (!used.has(operation)) used.set(operation, at);
      if (!declared.includes(operation))
        findings.push({
          code: "E_CALL_UNDECLARED",
          item: id,
          operation,
          at,
          message: `${id} calls ${operation} at ${at}, but its uses in addon.spec.json do not list it.`,
        });
    }
    const way =
      "Write the resource by its name in a direct call of the function, as in budgetsOf(project, ctx.clockify.tasks), or pass ctx.clockify and call ctx.clockify.<resource>.<operation>.";
    // A call that the check cannot name can be the operation that looks unused, so the advice is to name it.
    for (const [at, what] of unfollowed)
      findings.push({
        code: "E_CALL_UNFOLLOWED",
        item: id,
        at,
        message: `${id} ${what} a Clockify resource at ${at}, and the check cannot see which resource it is. ${way}`,
      });
    for (const operation of declared) {
      if (called.has(operation)) continue;
      const at = left.get(operation.split(".")[0]);
      if (unfollowed.size || dynamic.size || at) unproven.add(operation);
      if (unfollowed.size || dynamic.size) continue;
      if (at)
        findings.push({
          code: "E_CALL_UNFOLLOWED",
          item: id,
          operation,
          at,
          message: `${id} hands on ctx.clockify.${operation.split(".")[0]} at ${at} where the check cannot follow it, so it cannot see whether the code calls ${operation}. ${way} If nothing calls ${operation}, remove it from uses.`,
        });
      else
        findings.push({
          code: "E_OPERATION_UNUSED",
          item: id,
          operation,
          ...(stub && { stub }),
          message: stub
            ? `${id} lists ${operation} in uses, but its handler is still the generated stub. Implement it.`
            : `${id} lists ${operation} in uses, but no code it reaches calls it. Remove it from uses.`,
        });
    }
    for (const at of dynamic)
      findings.push({
        code: "E_CALL_DYNAMIC",
        item: id,
        at,
        message: `${id} picks a Clockify operation by a computed name at ${at}. Call each operation by name so the scope check can prove it.`,
      });
    for (const { operation, at, window, reason } of raw) {
      if (reason) {
        escapes.push({
          code: "E_RAW_TIME_WINDOW",
          item: id,
          operation,
          at,
          reason,
          message: `${id} calls ${operation} directly at ${at}. Reason given: ${reason}`,
        });
        continue;
      }
      const helpers = new Intl.ListFormat("en-GB", {
        type: "disjunction",
      }).format(
        helpersFor(operation, analysis.manifests).map(({ name }) => name),
      );
      findings.push({
        code: "E_RAW_TIME_WINDOW",
        item: id,
        operation,
        at,
        message:
          `${id} calls ${operation} directly at ${at}. Clockify reads its start and end as wall-clock time in the caller's time zone, so a UTC window is shifted by the installing user's offset. Use ${helpers} instead.` +
          (reason === ""
            ? " The raw-time-window comment above the call gives no reason. Write one after the colon."
            : window
              ? ""
              : " If the call sends no start or end, write its argument as an object literal without them."),
      });
    }
    for (const { decision, reading, how, at } of shown) {
      const choice = spec.decisions?.[decision]?.choice;
      if (!choice || choice === reading) continue;
      const option = decisionPoints
        .find((point) => point.id === decision)
        .options.find((item) => item.id === choice);
      findings.push({
        code: "E_DECISION_CONTRADICTED",
        item: id,
        decision,
        at,
        message: `${id} ${readings[decision][reading]} at ${at} (${how}), but decisions.${decision} in addon.spec.json is \`${choice}\`: ${option.label} Change the code. If the decision is wrong, change it and have the new proposal approved.`,
      });
    }
    for (const { read, at, reason } of clocks) {
      const message = `${id} reads the process's clock with ${read} at ${at}.`;
      if (reason)
        escapes.push({
          code: "E_RAW_CLOCK",
          item: id,
          at,
          reason,
          message: `${message} Reason given: ${reason}`,
        });
      else
        findings.push({
          code: "E_RAW_CLOCK",
          item: id,
          at,
          message:
            `${message} The tests run the add-on at the dates they choose, such as a week start or a daylight-saving change, only through the handler's clock. Use ctx.now() instead, and give library code the time as an argument.` +
            (reason === ""
              ? " The raw-clock comment above the read gives no reason. Write one after the colon."
              : ""),
        });
    }
    if (stub) for (const operation of declared) pending.add(operation);
    slots[id] = {
      files: group.files,
      declared,
      calls: [...called.keys()].sort(),
    };
  }
  const scopeOf = (operation) => rows.get(operation)?.addonScope.scope;
  const required = new Map();
  for (const [operation, at] of used) {
    const scope = scopeOf(operation);
    if (scope && !required.has(scope))
      required.set(scope, `${operation} at ${at}`);
  }
  const declaredScopes = [...(plan.manifest.scopes ?? [])].sort();
  for (const [scope, reason] of required)
    if (!declaredScopes.includes(scope))
      findings.push({
        code: "E_SCOPE_MISSING",
        item: scope,
        message: `The manifest does not request ${scope}, which ${reason} needs.`,
      });
  const stubbed = new Set([...pending].map(scopeOf));
  const open = new Set([...unproven].map(scopeOf));
  for (const scope of declaredScopes)
    if (!required.has(scope) && !open.has(scope))
      findings.push({
        code: "E_SCOPE_UNUSED",
        item: scope,
        ...(stubbed.has(scope) && { stub: true }),
        message: `The manifest requests ${scope}, but no handler calls an operation that needs it.`,
      });
  return {
    directory,
    ok: findings.length === 0,
    scopes: { declared: declaredScopes, required: [...required.keys()].sort() },
    slots,
    findings,
    escapes,
  };
}

/**
 * The helper-operations.json of a helper package: each function that `entry` exports and that calls a Clockify
 * operation on a client it is given. `uses` lists the operations it always calls. `mayUse` lists those it calls
 * only inside a branch, and those that a helper it calls may use.
 */
export function helperOperations({ directory, entry }) {
  const folder = resolve(directory);
  const ts = loadTypeScript(folder);
  const catalog = peer(client + "/addon-scopes", folder).ADDON_SCOPE_OPERATIONS;
  const analysis = analyse(ts, folder, catalog, true);
  if (!analysis)
    refuse(
      "E_SPEC_PEER",
      client,
      `TypeScript cannot resolve ${client} from ${entry}. Build the paired client first.`,
    );
  const { program, checker, walk } = analysis;
  const module = checker.getSymbolAtLocation(
    program.getSourceFile(join(folder, entry)),
  );
  const helpers = {};
  for (const exported of checker.getExportsOfModule(module)) {
    const symbol =
      exported.flags & ts.SymbolFlags.Alias
        ? checker.getAliasedSymbol(exported)
        : exported;
    const declaration = symbol.valueDeclaration;
    if (
      !declaration ||
      !checker.getTypeOfSymbol(symbol).getCallSignatures().length
    )
      continue;
    const required = new Set();
    const optional = new Set();
    for (const { operation, may } of walk(declaration).calls)
      (may ? optional : required).add(operation);
    if (!required.size && !optional.size) continue;
    const mayUse = [...optional].filter((name) => !required.has(name)).sort();
    helpers[exported.name] = {
      uses: [...required].sort(),
      ...(mayUse.length && { mayUse }),
    };
  }
  return {
    package: packageAround(join(folder, entry)).name,
    helpers: Object.fromEntries(
      Object.entries(helpers).sort(([a], [b]) => (a < b ? -1 : 1)),
    ),
  };
}
