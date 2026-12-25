import ts from "typescript";
import { expect, it } from "vitest";
import {
  entryUsers,
  probePieces,
  unrunPieces,
} from "../../create-clockify-addon/src/planted/entry-users.mjs";

const root = "/addon";
/** What the finder says about the `read()` calls in the files, which import it as an add-on imports a helper of the kit. */
function users(files: Record<string, string>) {
  const sources = new Map(
    Object.entries({
      ...files,
      "kit.d.ts": "export declare function read(): Promise<string[]>;",
    }).map(([name, text]) => [`${root}/${name}`, text]),
  );
  const options = {
    strict: true,
    noLib: false,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
  };
  const host = ts.createCompilerHost(options);
  const { getSourceFile, fileExists } = host;
  host.getSourceFile = (name, version, ...rest) => {
    const text = sources.get(name);
    return text === undefined
      ? getSourceFile.call(host, name, version, ...rest)
      : ts.createSourceFile(name, text, version, true);
  };
  host.fileExists = (name) => sources.has(name) || fileExists.call(host, name);
  host.readFile = (name) => sources.get(name);
  host.directoryExists = () => true;
  host.getCurrentDirectory = () => root;
  const program = ts.createProgram([...sources.keys()], options, host);
  program.getTypeChecker();
  const nodes: ts.Node[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isIdentifier(node) && node.text === "read" && ts.isCallExpression(node.parent))
      nodes.push(node);
    ts.forEachChild(node, visit);
  };
  for (const name of Object.keys(files)) visit(program.getSourceFile(`${root}/${name}`)!);
  const { shared, pieces } = entryUsers({ ts, program, directory: root })(nodes);
  for (const [name, text] of Object.entries(files)) {
    const probed = probePieces(
      text,
      pieces.filter(({ file }) => file === name),
      "./runtime.mjs",
    );
    const { diagnostics } = ts.transpileModule(probed, {
      reportDiagnostics: true,
      compilerOptions: options,
    });
    expect(diagnostics, probed).toEqual([]);
  }
  const codes = (some: readonly { place: string; code: string }[]) =>
    some.map(({ place, code }) => `${place.replace("src/", "")} ${code}`);
  return {
    shared: codes(shared),
    pieces: codes(pieces),
    unrun: codes(unrunPieces(pieces, new Set())),
  };
}
const kit = 'import { read } from "../kit";\n';

it("takes the code after the read, and none before it or beside it", () => {
  const { shared, pieces } = users({
    "src/view.ts": `${kit}export default async (from: string) => {
  if (!from) throw new Error("No day.");
  const limit = 3;
  const list = await read();
  if (list.length > limit) return list.slice(0, limit);
  if (limit > 2) throw new Error("A fixed text.");
  return from ? list : [];
};
export const other = (names: string[]) => names.length;
`,
  });
  expect(shared).toEqual([]);
  expect(pieces).toEqual([
    "view.ts:5 const list = await read();",
    "view.ts:6 if (list.length > limit) return list.slice(0, limit);",
    "view.ts:6 return list.slice(0, limit);",
    "view.ts:8 return from ? list : [];",
    "view.ts:8 list",
  ]);
});

it("follows the entries into the functions that get them, and into what a loop did before", () => {
  const { shared, pieces } = users({
    "src/sum.ts": `export const sum = (rows: string[]) => (rows.length > 9 ? 9 : rows.length);\n`,
    "src/view.ts": `${kit}import { sum } from "./sum";
export default async () => {
  let last = "";
  for (const day of ["a", "b"]) {
    if (last === day) last += day;
    const rows = await read();
    last = String(sum(rows)) || day;
  }
  return 1;
};
`,
  });
  expect(shared).toEqual([]);
  expect(pieces).toEqual(
    expect.arrayContaining(["sum.ts:1 rows.length", "view.ts:6 last += day;"]),
  );
  expect(pieces).not.toContain("view.ts:10 return 1;");
});

it("follows a function only when it gets the entries, also as a callback, from an object or as a default export", () => {
  const { pieces } = users({
    "src/other.ts": `export const other = (from: string) => { const names = from.split("-"); return names.length > 2 ? names : []; };\n`,
    "src/total.ts": `export default (rows: string[]) => { if (rows.length) return rows.length; return 0; };\n`,
    "src/rows.ts": `export const by = { size: (rows: string[]) => { if (rows.length > 5) return rows.length; return 0; } };
export const long = (row: string) => { if (row.length > 7) return row; return ""; };
`,
    "src/view.ts": `${kit}import { other } from "./other";
import { by, long } from "./rows";
import total from "./total";
export default async (from: string) => {
  const rows = await read();
  return [other(from), by.size(rows), total(rows), rows.map(long)];
};
`,
  });
  const files = new Set(pieces.map((piece) => piece.split(":")[0]));
  expect([...files].toSorted()).toEqual(["rows.ts", "total.ts", "view.ts"]);
  expect(pieces).toEqual(
    expect.arrayContaining(["rows.ts:1 return rows.length;", "rows.ts:2 return row;"]),
  );
});

it("names each use of a read that several share, through functions, objects and lists of the module", () => {
  const file = (text: string) => users({ "src/lib.ts": `${kit}${text}` }).shared;
  expect(
    file(`async function list() { return read(); }
export const one = async () => (await list()).length;
export const two = async () => list();
`),
  ).toEqual(["lib.ts:3 list", "lib.ts:4 list"]);
  expect(
    file(`const store = { list: async () => read() };
export const one = () => store.list();
export const two = () => store.list();
`),
  ).toEqual(["lib.ts:3 store", "lib.ts:4 store"]);
  expect(
    file(`const kept = new Set<string>();
export const one = async () => { for (const row of await read()) kept.add(row); };
export const two = () => kept.size;
`),
  ).toEqual(["lib.ts:4 kept"]);
  expect(file("export const one = async () => [await read(), await read()];\n")).toEqual([
    "lib.ts:2 read",
    "lib.ts:2 read",
  ]);
  expect(file("export const one = async () => (await read()).length;\n")).toEqual([]);
});

it("names a piece once, without the pieces inside it", () => {
  const { unrun } = users({
    "src/view.ts": `${kit}export default async () => {
  const list = await read();
  if (list.length) {
    const first = list[0] ?? "";
    return first;
  }
  return list;
};
`,
  });
  expect(unrun).toEqual([
    "view.ts:3 const list = await read();",
    'view.ts:4 if (list.length) { const first = list[0] ?? ""; return first…',
    "view.ts:8 return list;",
  ]);
});
