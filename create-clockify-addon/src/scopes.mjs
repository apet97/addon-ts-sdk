import { existsSync, readFileSync, realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve, sep } from "node:path";
import { format } from "prettier";
import { compileSpec, peer } from "./compile.mjs";
import { project } from "./project.mjs";
import { refuse } from "./schema.mjs";

const client = "@apet97/clockify115-sdk";
const sdk = "@apet97/clockify-addon-sdk";
const handlers = "src/handlers/";

/** Strip parentheses, casts and non-null assertions, so `(ctx.clockify as any).x.y` still resolves. */
function bare(ts, node) {
  while (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isTypeAssertionExpression(node) ||
    ts.isNonNullExpression(node) ||
    (ts.isSatisfiesExpression && ts.isSatisfiesExpression(node))
  )
    node = node.expression;
  return node;
}

/** The folder of the Clockify client package, whose declarations type the handler's client. */
function packageRoot(file) {
  for (
    let folder = dirname(file);
    folder !== dirname(folder);
    folder = dirname(folder)
  ) {
    const manifest = join(folder, "package.json");
    if (
      existsSync(manifest) &&
      JSON.parse(readFileSync(manifest, "utf8")).name === client
    )
      return folder + sep;
  }
  refuse("E_SPEC_PEER", client, `Install ${client} in the project.`);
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
 * Find the Clockify operations that each handler reaches, through helpers, aliases and casts.
 * Walks the TypeScript program from every handler file and follows each project declaration it references.
 */
function analyse(ts, directory, catalog) {
  const config = ts.getParsedCommandLineOfConfigFile(
    join(directory, "tsconfig.json"),
    {},
    { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {} },
  );
  const src = resolve(directory, "src") + sep;
  const options = { ...config?.options, noEmit: true };
  // Without the SDK's types every client call is untyped, so the check could prove nothing.
  const [types, scopes] = [sdk + "/define", client + "/addon-scopes"].map(
    (name) =>
      ts.resolveModuleName(name, join(src, "index.ts"), options, ts.sys)
        .resolvedModule,
  );
  if (!types || !scopes) return;
  const sdkRoot = packageRoot(realpathSync(scopes.resolvedFileName));
  const program = ts.createProgram({
    rootNames: (config?.fileNames ?? []).filter((name) =>
      resolve(name).startsWith(src),
    ),
    options,
  });
  const checker = program.getTypeChecker();
  const known = new Set(catalog.map((row) => row.operation));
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
  /** The resource name and type that an expression holds, or undefined. */
  function resourceOf(input, seen = new Set()) {
    const node = bare(ts, input);
    if (ts.isPropertyAccessExpression(node)) {
      const type = member(
        checker.getTypeAtLocation(bare(ts, node.expression)),
        node.name.text,
        node,
      );
      if (type && isResource(type, node)) return { name: node.name.text, type };
      // A cast or a narrower type hides the resource. The name still says which operation runs.
      return isWorkspace(node.expression)
        ? { name: node.name.text, type: undefined }
        : undefined;
    }
    if (!ts.isIdentifier(node) || seen.has(node)) return;
    seen.add(node);
    const type = checker.getTypeAtLocation(node);
    if (!isResource(type, node)) return;
    const symbol = checker.getSymbolAtLocation(node);
    const declaration = symbol?.valueDeclaration ?? symbol?.declarations?.[0];
    if (!declaration) return;
    if (
      ts.isBindingElement(declaration) &&
      ts.isObjectBindingPattern(declaration.parent)
    )
      return {
        name: (declaration.propertyName ?? declaration.name).getText(),
        type,
      };
    if (ts.isVariableDeclaration(declaration) && declaration.initializer) {
      const found = resourceOf(declaration.initializer, seen);
      return found && { name: found.name, type };
    }
  }
  function isWorkspace(node) {
    const type = checker.getTypeAtLocation(bare(ts, node));
    return (
      /\bBridgeWorkspace</.test(checker.typeToString(type)) ||
      type
        .getProperties()
        .some((property) =>
          isResource(checker.getTypeOfSymbolAtLocation(property, node), node),
        )
    );
  }

  const memo = new Map();
  function walkSlot(file) {
    const calls = [];
    const dynamic = [];
    const visited = new Set();
    const queue = [file];
    const add = (operation, node) => {
      if (known.has(operation)) calls.push({ operation, at: where(node) });
    };
    const follow = (identifier) => {
      let symbol = checker.getSymbolAtLocation(identifier);
      if (symbol && symbol.flags & ts.SymbolFlags.Alias)
        symbol = checker.getAliasedSymbol(symbol);
      for (const declaration of symbol?.declarations ?? []) {
        if (!own(declaration) || visited.has(declaration)) continue;
        const target =
          ts.isBindingElement(declaration) ||
          ts.isParameter(declaration) ||
          ts.isImportSpecifier(declaration) ||
          ts.isImportClause(declaration)
            ? undefined
            : declaration;
        if (target) queue.push(target);
      }
    };
    const visit = (node) => {
      if (ts.isPropertyAccessExpression(node)) {
        const resource = resourceOf(node.expression);
        if (
          resource &&
          (!resource.type ||
            isClientFn(
              member(resource.type, node.name.text, node) ?? resource.type,
            ))
        )
          add(`${resource.name}.${node.name.text}`, node);
      } else if (ts.isElementAccessExpression(node)) {
        const target = bare(ts, node.expression);
        if (
          !ts.isStringLiteralLike(node.argumentExpression) &&
          (isWorkspace(target) || resourceOf(target))
        )
          dynamic.push(where(node));
      } else if (
        ts.isVariableDeclaration(node) &&
        ts.isObjectBindingPattern(node.name) &&
        node.initializer
      ) {
        const resource = resourceOf(node.initializer);
        if (resource)
          for (const element of node.name.elements)
            add(
              `${resource.name}.${(element.propertyName ?? element.name).getText()}`,
              element,
            );
      }
      if (ts.isIdentifier(node)) follow(node);
      ts.forEachChild(node, visit);
    };
    while (queue.length) {
      const node = queue.pop();
      if (visited.has(node)) continue;
      visited.add(node);
      visit(node);
    }
    return { calls, dynamic };
  }
  return (name) => {
    if (!memo.has(name)) {
      const file = program.getSourceFile(join(directory, name));
      memo.set(name, file ? walkSlot(file) : undefined);
    }
    return memo.get(name);
  };
}

/**
 * Compare the Clockify calls that the code makes with the operations and scopes that the spec declares.
 * The result proves the scopes minimal and complete, or lists each finding with a code and a location.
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
  const reach = analyse(ts, directory, catalog);
  if (!reach) {
    if (options.optional) return;
    refuse(
      "E_SCOPE_CHECK_UNAVAILABLE",
      directory,
      `TypeScript cannot resolve ${sdk} and ${client} from src. Run npm install.`,
    );
  }
  const findings = [];
  const slots = {};
  const used = new Map();
  /** A link page and its submit handler share one uses list, so they are checked together. */
  const groups = new Map();
  /** Operations that only unimplemented generated stubs declare. */
  const pending = new Set();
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
    const dynamic = new Set();
    for (const file of group.files) {
      const found = reach(file);
      for (const { operation, at } of found?.calls ?? [])
        if (!called.has(operation)) called.set(operation, at);
      for (const at of found?.dynamic ?? []) dynamic.add(at);
    }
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
    for (const operation of declared)
      if (!called.has(operation))
        findings.push({
          code: "E_OPERATION_UNUSED",
          item: id,
          operation,
          ...(stub && { stub }),
          message: stub
            ? `${id} lists ${operation} in uses, but its handler is still the generated stub. Implement it.`
            : `${id} lists ${operation} in uses, but no code it reaches calls it. Remove it from uses.`,
        });
    for (const at of dynamic)
      findings.push({
        code: "E_CALL_DYNAMIC",
        item: id,
        at,
        message: `${id} picks a Clockify operation by a computed name at ${at}. Call each operation by name so the scope check can prove it.`,
      });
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
  for (const scope of declaredScopes)
    if (!required.has(scope))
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
  };
}
