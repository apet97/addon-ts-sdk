import { readFile } from "node:fs/promises";
import { createRequire, isBuiltin } from "node:module";
import { join } from "node:path";

const nodeOnly = " It is part of Node, not of Workers.";
const inStore = " Keep the value in the add-on's store.";
/**
 * The globals that Node has and a Worker does not, at the compatibility date of the generated wrangler.toml, with
 * what to use instead. addon-sdk/tests/worker-globals.test.ts measures the list in workerd. The last five are new in
 * Node 26.
 */
export const missingInWorkers = {
  Buffer: " Use Uint8Array, TextEncoder, TextDecoder, btoa and atob.",
  process: ' Read a setting with `import { env } from "cloudflare:workers"`.',
  global: " Use globalThis.",
  setImmediate: " Use setTimeout.",
  clearImmediate: " Use clearTimeout.",
  Performance: nodeOnly,
  PerformanceEntry: nodeOnly,
  PerformanceMark: nodeOnly,
  PerformanceMeasure: nodeOnly,
  PerformanceObserver: nodeOnly,
  PerformanceObserverEntryList: nodeOnly,
  PerformanceResourceTiming: nodeOnly,
  BroadcastChannel: nodeOnly,
  Temporal: " Use Date.",
  Storage: inStore,
  localStorage: inStore,
  sessionStorage: inStore,
  QuotaExceededError: nodeOnly,
};
/** Those that the flag nodejs_compat does not add. */
export const missingWithNodejsCompat = [
  "BroadcastChannel",
  "QuotaExceededError",
  "Storage",
  "Temporal",
  "localStorage",
  "sessionStorage",
];

/** The modules of Node that a Worker has without a flag. The same test measures them. */
export const modulesInWorkers = ["process"];
/** What to use instead of another one. */
const missingModules = {
  crypto: " Use the global `crypto`.",
  "timers/promises":
    " Wait with `await new Promise((done) => setTimeout(done, ms))`.",
  timers: " Use the global `setTimeout`.",
  buffer: missingInWorkers.Buffer,
};

/** Whether an npm package has the name of a Node module, such as `buffer`. The bundler takes the package then. */
function isInstalled(name, file) {
  try {
    createRequire(file).resolve(name + "/package.json");
    return true;
  } catch (error) {
    return error.code === "ERR_PACKAGE_PATH_NOT_EXPORTED";
  }
}

/**
 * The places in src of a Worker project that use a global which Workers do not have, or import a module of Node.
 * The offline tests run the handlers in Node, where such code works. A file that tests a name with `typeof` handles its absence.
 */
export async function workerGlobals(
  ts,
  { program, checker, own, where },
  directory,
) {
  const wrangler = await readFile(
    join(directory, "wrangler.toml"),
    "utf8",
  ).catch(() => "");
  const flagged = (flag) =>
    new RegExp(`^\\s*compatibility_flags\\s*=[^#]*?["']${flag}["']`, "m").test(
      wrangler,
    );
  const compat = flagged("nodejs_compat");
  const missing = compat
    ? missingWithNodejsCompat
    : Object.keys(missingInWorkers);
  const findings = [];
  const add = (at, what, instead, byFlag) =>
    findings.push({
      code: "E_WORKER_GLOBAL",
      item: at.replace(/:\d+$/, ""),
      at,
      message:
        `${at} ${what}, which a Worker does not have. The offline tests run this code in Node, so they pass, and the deployed Worker fails.${instead}` +
        (byFlag
          ? ' Or set compatibility_flags = ["nodejs_compat"] in wrangler.toml.'
          : ""),
    });
  /** The module of Node that a statement loads when the Worker starts. The bundler drops an import of types alone. */
  const nodeModule = (statement) => {
    const from = statement.moduleSpecifier?.text;
    if (!from || from.startsWith(".") || !isBuiltin(from)) return;
    const name = from.replace(/^node:/, "");
    if (modulesInWorkers.includes(name) || statement.isTypeOnly) return;
    if (name === "async_hooks" && flagged("nodejs_als")) return;
    if (name === from && isInstalled(name, statement.getSourceFile().fileName))
      return;
    const clause = statement.importClause;
    if (!clause) return name;
    const names = [
      clause,
      clause.namedBindings,
      ...(clause.namedBindings?.elements ?? []),
    ].filter((item) => item?.name);
    return !clause.isTypeOnly && names.some((item) => usedAsValue(item.name))
      ? name
      : undefined;
  };
  /** Whether the file uses an imported name in more than types. */
  const usedAsValue = (name) => {
    const symbol = checker.getSymbolAtLocation(name);
    let used = false;
    const visit = (node) => {
      if (used || ts.isTypeNode(node) || ts.isImportDeclaration(node)) return;
      used =
        ts.isIdentifier(node) &&
        node.text === name.text &&
        (ts.isShorthandPropertyAssignment(node.parent)
          ? checker.getShorthandAssignmentValueSymbol(node.parent)
          : checker.getSymbolAtLocation(node)) === symbol;
      ts.forEachChild(node, visit);
    };
    visit(name.getSourceFile());
    return used;
  };
  for (const file of program.getSourceFiles()) {
    if (!own(file)) continue;
    if (!compat)
      for (const statement of file.statements) {
        const name = nodeModule(statement);
        if (name)
          add(
            where(statement),
            `imports node:${name}`,
            missingModules[name] ?? nodeOnly,
            true,
          );
      }
    const used = new Map();
    const tested = new Set();
    const visit = (node) => {
      if (ts.isTypeNode(node)) return;
      if (ts.isIdentifier(node) && missing.includes(node.text)) {
        const { parent } = node;
        if (ts.isTypeOfExpression(parent)) tested.add(node.text);
        else if (!used.has(node.text) && isGlobal(node, parent))
          used.set(node.text, where(node));
      }
      ts.forEachChild(node, visit);
    };
    const isGlobal = (node, parent) => {
      if (ts.isPropertyAccessExpression(parent) && parent.name === node)
        return parent.expression.getText() === "globalThis";
      const symbol = ts.isShorthandPropertyAssignment(parent)
        ? checker.getShorthandAssignmentValueSymbol(parent)
        : checker.getSymbolAtLocation(node);
      return !symbol?.declarations?.some(own);
    };
    visit(file);
    for (const [name, at] of used)
      if (!tested.has(name))
        add(
          at,
          `uses ${name}`,
          missingInWorkers[name],
          !missingWithNodejsCompat.includes(name),
        );
  }
  return findings;
}
