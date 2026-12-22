import { readFile } from "node:fs/promises";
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

/**
 * The places in src of a Worker project that use a global which Workers do not have. The offline tests run the
 * handlers in Node, where such code works. A file that tests a name with `typeof` handles its absence.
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
  const compat = /^\s*compatibility_flags\s*=[^#]*?["']nodejs_compat["']/m.test(
    wrangler,
  );
  const missing = compat
    ? missingWithNodejsCompat
    : Object.keys(missingInWorkers);
  const findings = [];
  for (const file of program.getSourceFiles()) {
    if (!own(file)) continue;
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
        findings.push({
          code: "E_WORKER_GLOBAL",
          item: at.replace(/:\d+$/, ""),
          at,
          message:
            `${at} uses ${name}, which a Worker does not have. The offline tests run this code in Node, so they pass, and the deployed Worker fails.${missingInWorkers[name]}` +
            (missingWithNodejsCompat.includes(name)
              ? ""
              : ' Or set compatibility_flags = ["nodejs_compat"] in wrangler.toml.'),
        });
  }
  return findings;
}
