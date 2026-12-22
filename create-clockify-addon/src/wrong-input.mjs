import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { parse } from "./code.mjs";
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

/** The names of the query parameters that the code under src/ reads. A page declares none. */
async function queryNames(directory) {
  const ts = loadTypeScript(directory);
  const names = new Set();
  for (const folder of ["src/handlers", "src/lib"]) {
    const files = await readdir(join(directory, folder), {
      recursive: true,
    }).catch((error) => {
      if (error.code !== "ENOENT") throw error;
      return [];
    });
    for (const file of files.filter((name) => name.endsWith(".ts")))
      for (const name of namesRead(
        ts,
        parse(ts, await readFile(join(directory, folder, file), "utf8")),
      ))
        names.add(name);
  }
  return [...names];
}

/** Query strings that no page should fail on, for the parameters that the code reads. */
export async function wrongQueries(directory) {
  const names = await queryNames(directory);
  const read = names.length ? names : ["page"];
  return [
    ["with words in its query", "not-a-value"],
    ["with an empty query value", ""],
    ["with a very long query value", longQuery],
  ].map(([label, value]) => ({
    label,
    query: Object.fromEntries(read.map((name) => [name, value])),
  }));
}

/** Whether the handler in `file` reads the body of its request: `ctx.body` or `{ body }`, whatever it calls `ctx`. */
export async function readsBody(directory, file) {
  const ts = loadTypeScript(directory);
  const parameters = new Set();
  let found = false;
  const isContext = (expression) => {
    const node = expression && bare(ts, expression);
    return node && ts.isIdentifier(node) && parameters.has(node.text);
  };
  (function visit(node) {
    if (ts.isParameter(node) && ts.isIdentifier(node.name))
      parameters.add(node.name.text);
    else if (ts.isPropertyAccessExpression(node) && node.name.text === "body")
      found ||= isContext(node.expression);
    else if (
      ts.isBindingElement(node) &&
      (node.propertyName ?? node.name).text === "body"
    ) {
      const holder = node.parent.parent;
      found ||= ts.isParameter(holder) || isContext(holder.initializer);
    }
    ts.forEachChild(node, visit);
  })(parse(ts, await readFile(join(directory, file), "utf8")));
  return Boolean(found);
}
