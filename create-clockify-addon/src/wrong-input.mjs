import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { parse } from "./code.mjs";
import { formsOf, partsOf } from "./page-forms.mjs";
import { loadTypeScript } from "./project-tools.mjs";
import { bare } from "./syntax.mjs";

/** Longer than every text that Clockify or a form of an add-on takes. */
const longText = "x".repeat(20_000);
/** Long, but short enough for a URL. */
const longQuery = "x".repeat(2_000);
const wrongValues = {
  string: { wrong: "type" },
  date: "not-a-date",
  number: "not-a-number",
  integer: "1.5",
  boolean: "not-a-boolean",
  "string[]": [{ wrong: "type" }],
};
const kindOf = (type) => type.replace(/\?$/, "");

/** One declared set of fields with one thing wrong in each case. `sample` holds the required fields. */
function* brokenFields(declared, sample) {
  for (const [name, type] of Object.entries(declared ?? {})) {
    const { [name]: _, ...rest } = sample;
    if (!type.endsWith("?")) yield [`without ${name}`, rest];
    yield [
      `with a wrong type in ${name}`,
      { ...sample, [name]: wrongValues[kindOf(type)] },
    ];
    if (kindOf(type).startsWith("string"))
      yield [`with a very long ${name}`, { ...sample, [name]: longText }];
  }
}

/**
 * Requests with something wrong in them for one view or action: each has a `label`, and a `query` or a `body`
 * object, or the `raw` text of a body. An action without a declared body reads what it gets by itself, so it gets
 * only bodies that hold no object.
 */
export function wrongRequests({ route, descriptor }, sample) {
  const cases = [];
  for (const [label, fields] of brokenFields(descriptor.query, sample.query))
    cases.push({
      label,
      query: Object.fromEntries(
        Object.entries(fields).map(([name, value]) => [
          name,
          (typeof value === "object" ? "{}" : String(value)).slice(
            0,
            longQuery.length,
          ),
        ]),
      ),
    });
  if (route.method === "GET") return cases;
  for (const [label, body] of brokenFields(descriptor.body, sample.body ?? {}))
    cases.push({ label, body });
  for (const [label, raw] of [
    ["with a body that is no JSON", '{"broken'],
    ["with an empty body", ""],
    ["with a list as its body", "[]"],
    ["with null as its body", "null"],
  ])
    cases.push({ label, raw });
  return cases;
}

const searchMethods = new Set(["get", "getAll", "has"]);
const queries = new Set(["query", "searchParams"]);

/** The names that code reads from a request's query: `query.day`, `query["day"]`, `query.get("day")` and `const { day } = query`. */
function namesRead(ts, source) {
  const names = [];
  const aliases = new Set(queries);
  const isQuery = (expression) => {
    const node = bare(ts, expression);
    return (
      (ts.isIdentifier(node) && aliases.has(node.text)) ||
      (ts.isPropertyAccessExpression(node) && queries.has(node.name.text))
    );
  };
  const picked = (pattern) => {
    for (const { propertyName, name, dotDotDotToken } of pattern.elements)
      if (!dotDotDotToken) names.push((propertyName ?? name).text);
  };
  (function visit(node) {
    if (ts.isPropertyAccessExpression(node) && isQuery(node.expression)) {
      const { parent, name } = node;
      if (!ts.isCallExpression(parent) || parent.expression !== node)
        names.push(name.text);
      else if (searchMethods.has(name.text))
        names.push(parent.arguments[0]?.text);
    } else if (ts.isElementAccessExpression(node) && isQuery(node.expression))
      names.push(node.argumentExpression.text);
    else if (
      (ts.isVariableDeclaration(node) &&
        node.initializer &&
        isQuery(node.initializer)) ||
      (ts.isBindingElement(node) &&
        queries.has((node.propertyName ?? node.name).text))
    ) {
      if (ts.isObjectBindingPattern(node.name)) picked(node.name);
      else aliases.add(node.name.text);
    }
    ts.forEachChild(node, visit);
  })(source);
  return names.filter(Boolean);
}

/** The names of the query parameters that each file under src/ reads, by the path of the file. */
export async function queryNames(directory) {
  const ts = loadTypeScript(directory);
  const names = new Map();
  for (const folder of ["src/handlers", "src/lib"]) {
    const files = await readdir(join(directory, folder), {
      recursive: true,
    }).catch((error) => {
      if (error.code !== "ENOENT") throw error;
      return [];
    });
    for (const file of files.filter((name) => name.endsWith(".ts")))
      names.set(
        `${folder}/${file.replaceAll("\\", "/")}`,
        namesRead(
          ts,
          parse(ts, await readFile(join(directory, folder, file), "utf8")),
        ),
      );
  }
  return names;
}

/** The query parameters that a page itself sends: the fields of a form without an action, and the lists in parts. */
export const queriesOf = (html) => [
  ...formsOf(html)
    .filter(({ action }) => action === undefined)
    .flatMap(({ fields }) => fields.map(({ name }) => name)),
  ...[...partsOf(html)].flatMap(
    ({ attributes }) => attributes?.["data-part"] ?? [],
  ),
];

/**
 * Query strings that no request should fail on, for these parameters. Each one is wrong alone too: an add-on that
 * refuses the first of them does not show what the others do.
 */
export function wrongQueries(names) {
  const all = [...new Set(names)];
  return [
    ["with words in its query", "not-a-value"],
    ["with an empty query value", ""],
    ["with a very long query value", longQuery],
  ].flatMap(([label, value]) =>
    [all, ...(all.length > 1 ? all.map((name) => [name]) : [])].map((some) => ({
      label: some === all ? label : `${label} (only ${some[0]})`,
      query: Object.fromEntries(some.map((name) => [name, value])),
    })),
  );
}

/**
 * How the handler in `file` uses the body of its request, whatever it calls `ctx`: "reads" for `ctx.body`, `{ body }` or
 * the same of `ctx.request`, "hands on" when it gives `ctx` to a function of the project, which can read it.
 */
export async function bodyUse(directory, file) {
  const ts = loadTypeScript(directory);
  const contexts = new Set();
  const requests = new Set();
  /** The functions of the project that the file names: its own and those that it imports. */
  const functions = new Set();
  let reads = false;
  let handsOn = false;
  const isNamed = (node, names) =>
    ts.isIdentifier(node) && names.has(node.text);
  const holdsBody = (expression) => {
    const node = expression && bare(ts, expression);
    if (!node) return false;
    return (
      isNamed(node, contexts) ||
      isNamed(node, requests) ||
      (ts.isPropertyAccessExpression(node) &&
        node.name.text === "request" &&
        isNamed(bare(ts, node.expression), contexts))
    );
  };
  const source = parse(ts, await readFile(join(directory, file), "utf8"));
  (function collect(node) {
    if (
      ts.isImportDeclaration(node) &&
      node.moduleSpecifier.text.startsWith(".")
    ) {
      const { name: whole, namedBindings } = node.importClause ?? {};
      for (const item of [whole, ...(namedBindings?.elements ?? [])])
        if (item) functions.add((item.name ?? item).text);
      if (namedBindings?.name) functions.add(namedBindings.name.text);
    }
    if (
      (ts.isFunctionDeclaration(node) || ts.isVariableDeclaration(node)) &&
      node.name &&
      ts.isIdentifier(node.name)
    )
      functions.add(node.name.text);
    ts.forEachChild(node, collect);
  })(source);
  (function visit(node) {
    if (ts.isParameter(node) && ts.isIdentifier(node.name))
      contexts.add(node.name.text);
    else if (ts.isPropertyAccessExpression(node) && node.name.text === "body")
      reads ||= holdsBody(node.expression);
    else if (ts.isBindingElement(node)) {
      const taken = (node.propertyName ?? node.name).text;
      const holder = node.parent.parent;
      const fromContext =
        ts.isParameter(holder) || holdsBody(holder.initializer);
      // `({ request: { body } })` takes it from a pattern in a pattern.
      const fromRequest =
        ts.isBindingElement(holder) && holder.propertyName?.text === "request";
      if (taken === "body") reads ||= fromContext || fromRequest;
      if (taken === "request" && fromContext && ts.isIdentifier(node.name))
        requests.add(node.name.text);
    } else if (ts.isCallExpression(node)) {
      let called = bare(ts, node.expression);
      while (ts.isPropertyAccessExpression(called)) called = called.expression;
      handsOn ||=
        isNamed(called, functions) &&
        node.arguments.some((item) => isNamed(bare(ts, item), contexts));
    }
    ts.forEachChild(node, visit);
  })(source);
  return reads ? "reads" : handsOn ? "hands on" : undefined;
}
