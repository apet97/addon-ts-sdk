import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";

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

const queryRead =
  /\bquery\s*\??\.\s*(?:get(?:All)?\(\s*["'`]([\w-]+)|(?!get\b|getAll\b|has\b)([A-Za-z_]\w*)\b(?!\s*\())|\bsearchParams\s*\.\s*get(?:All)?\(\s*["'`]([\w-]+)/g;

/** The names of the query parameters that the code under src/ reads. A page declares none. */
async function queryNames(directory) {
  const names = new Set();
  for (const folder of ["src/handlers", "src/lib"]) {
    const files = await readdir(join(directory, folder), {
      recursive: true,
    }).catch((error) => {
      if (error.code !== "ENOENT") throw error;
      return [];
    });
    for (const file of files.filter((name) => name.endsWith(".ts")))
      for (const match of (
        await readFile(join(directory, folder, file), "utf8")
      ).matchAll(queryRead))
        names.add(match[1] ?? match[2] ?? match[3]);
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
