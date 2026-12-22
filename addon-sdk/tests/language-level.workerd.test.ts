import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import ts from "typescript";
import { expect, it, onTestFinished } from "vitest";
import { projectNode } from "../../create-clockify-addon/src/node-version.mjs";
import { WRANGLER_COMPATIBILITY_DATE } from "../../create-clockify-addon/src/wrangler-date.mjs";
import { project, script, timeoutMs } from "./creator-projects";
import { tooOldFor } from "./node-needs";

const tooOld = tooOldFor("A generated project", projectNode);
const file = "src/new.ts";

/** Each function that the ECMAScript libraries of a project declare, as its path from globalThis. */
function promised(directory: string) {
  const { config } = ts.readConfigFile(join(directory, "tsconfig.json"), ts.sys.readFile);
  const { options } = ts.convertCompilerOptionsFromJson(config.compilerOptions, directory);
  const program = ts.createProgram([join(directory, file)], options);
  const checker = program.getTypeChecker();
  const seen = new Set<ts.Type>();
  // A class that extends an abstract one writes the abstract members itself, as `next` of Iterator.
  const declared = (symbol: ts.Symbol) =>
    symbol.name === "prototype" ||
    symbol.declarations?.some(
      (node) =>
        /\/lib\.es[^/]+$/.test(node.getSourceFile().fileName) &&
        !(ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Abstract),
    );
  const walk = (symbols: ts.Symbol[], path: string): string[] =>
    symbols.filter(declared).flatMap((symbol) => {
      const type = checker.getTypeOfSymbol(symbol);
      const callable = type.getCallSignatures().length + type.getConstructSignatures().length > 0;
      const prototype = symbol.name === "prototype" && !path.endsWith(".prototype.");
      // Another property can belong to each instance, and then the prototype does not have it.
      if (path && !callable && !prototype) return [];
      const name = path + symbol.name.replace(/^__@(\w+)@.*$/, "@$1");
      if (seen.has(type)) return [name];
      seen.add(type);
      return [name, ...walk(checker.getPropertiesOfType(type), `${name}.`)];
    });
  const source = program.getSourceFile(join(directory, file));
  return walk(checker.getSymbolsInScope(source!, ts.SymbolFlags.Value), "");
}

/** The names that the runtime of this function does not have. Its text also runs in workerd. */
function missing(names: string[]) {
  return names.filter((name) => {
    const path = name.split(".");
    const last = path.pop()!;
    const key = last.startsWith("@") ? Symbol[last.slice(1) as "iterator"] : last;
    const owner = path.reduce<unknown>(
      (value, part) => (value as Record<string, unknown> | undefined)?.[part],
      globalThis,
    );
    return owner !== undefined && !(key in Object(owner));
  });
}

async function missingInWorkerd(names: string[]) {
  const runtime = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      compatibilityDate: WRANGLER_COMPATIBILITY_DATE,
      script: `${missing}
        export default { fetch: async (request) => Response.json(missing(await request.json())) };`,
    }),
  );
  onTestFinished(() => runtime.dispose());
  const body = JSON.stringify(names);
  return (await runtime.dispatchFetch("http://worker/", { method: "POST", body })).json();
}

it.for([
  ["node", missing],
  ["worker", missingInWorkerd],
] as const)(
  "a %s project compiles the functions of its Node version, and none that its runtime lacks",
  { timeout: timeoutMs },
  async ([runtime, ask], { skip }) => {
    if (tooOld) return skip(tooOld);
    const directory = await project({
      runtime,
      store: "memory",
      components: { panel: { type: "sidebar" } },
    });
    await writeFile(
      join(directory, file),
      `export const last = (days: readonly number[]) => days.findLast((day) => day > 0);
export const months = (days: readonly string[]) => Object.groupBy(days, (day) => day.slice(0, 7));
export const all = (a: ReadonlySet<string>, b: ReadonlySet<string>) => new Set(a).union(b);
export const names = (people: ReadonlyMap<string, string>) => people.values().filter(Boolean).toArray();
export const word = (text: string) => /^[\\p{L}--[a-z]]+$/v.test(text);
export const exact = (text: string) => new RegExp(RegExp.escape(text));
export const stack = () => Promise.try(() => new AsyncDisposableStack());
`,
    );
    const typed = script(directory, "typecheck");
    expect(typed.status, typed.output).toBe(0);

    const names = promised(directory);
    expect(names).toEqual(
      expect.arrayContaining([
        "Promise.try",
        "RegExp.escape",
        "Float16Array",
        "Intl.DurationFormat",
        "Set.prototype.union",
        "Iterator.prototype.map",
        "AsyncDisposableStack",
      ]),
    );
    // No runtime has the last name, so the answer shows that the question finds a missing function.
    const none = "Array.prototype.sorted";
    expect(await ask([...names, none])).toEqual([none]);
  },
);
