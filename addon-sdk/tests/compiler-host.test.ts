import { mkdir, mkdtemp, realpath, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import ts from "typescript";
import { expect, it, onTestFinished } from "vitest";
import { compilerHost } from "../../create-clockify-addon/src/compiler-host.mjs";

const options = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.NodeNext,
  strict: true,
  // The errors of the project count here, not those of TypeScript's library, which take seconds to look for.
  skipLibCheck: true,
  types: [],
} satisfies ts.CompilerOptions;

/** A folder with these files, by path. */
async function folder(files: Readonly<Record<string, string>>) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "compiler-host-")));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, name)), { recursive: true });
    await writeFile(join(root, name), text);
  }
  return root;
}

const project = {
  "app/src/index.ts":
    'import { value } from "dep";\nimport { own } from "./own.js";\nexport const text: string = value + own;\nexport const exact: "a" | 1 = value;\n',
  "app/src/own.d.ts": "export declare const own: string;\n",
};
const dependency = "app/node_modules/dep/index.d.ts";
const dep = (type: string) => ({
  "app/node_modules/dep/package.json":
    '{ "name": "dep", "version": "1.0.0", "types": "index.d.ts" }',
  [dependency]: `export declare const value: ${type};\n`,
});

/** The program of the project in app/, as the creator makes one. */
function program(root: string, over: ts.CompilerOptions = {}) {
  const directory = join(root, "app");
  const settings = { ...options, ...over };
  const made = ts.createProgram({
    rootNames: [join(directory, "src/index.ts")],
    options: settings,
    host: compilerHost(ts, directory, settings),
  });
  return {
    file: (name: string) => {
      const found = made.getSourceFile(name);
      expect(found, name).toBeDefined();
      return found;
    },
    library: ts.getDefaultLibFilePath(settings),
    errors: () =>
      ts
        .getPreEmitDiagnostics(made)
        .map(({ messageText }) => ts.flattenDiagnosticMessageText(messageText, " ")),
  };
}

it("parses a package file and TypeScript's library once for the programs of several projects", async () => {
  const shared = await folder(dep("1"));
  const roots = await Promise.all([folder(project), folder(project)]);
  for (const root of roots)
    await symlink(join(shared, "app/node_modules"), join(root, "app/node_modules"), "junction");
  const [first, second] = [program(roots[0]!), program(roots[1]!)];
  expect(first.errors()).toEqual([]);
  expect(second.errors()).toEqual([]);
  for (const name of [join(shared, dependency), first.library])
    expect(second.file(name), name).toBe(first.file(name));
});

it("reads the files of the project itself for each program", async () => {
  const root = await folder({ ...project, ...dep("1") });
  const [first, second] = [program(root), program(root)];
  for (const name of ["index.ts", "own.d.ts"]) {
    const path = join(root, "app/src", name);
    expect(second.file(path), name).not.toBe(first.file(path));
  }
  expect(second.file(join(root, dependency))).toBe(first.file(join(root, dependency)));
});

it("parses a package file again after a change that keeps its size and its time", async () => {
  const root = await folder({ ...project, ...dep("1") });
  // npm gives each file of a package the same fixed time, so an upgrade can keep the size and the time of a file.
  const packed = new Date("1985-10-26T08:15:00Z");
  await utimes(join(root, dependency), packed, packed);
  expect(program(root).errors()).toEqual([]);
  await writeFile(join(root, dependency), dep("2")[dependency]!);
  await utimes(join(root, dependency), packed, packed);
  expect(program(root).errors()).toEqual([expect.stringMatching(/^Type '2' is not assignable/)]);
});

it("does not share a parsed file between options that parse it differently", async () => {
  const root = await folder({ ...project, ...dep("1") });
  const [newer, older] = [program(root), program(root, { target: ts.ScriptTarget.ES2020 })];
  for (const { errors } of [newer, older]) expect(errors()).toEqual([]);
  const path = join(root, dependency);
  expect(older.file(path)).not.toBe(newer.file(path));
  expect(newer.file(path)).toMatchObject({ languageVersion: ts.ScriptTarget.ES2022 });
  expect(older.file(path)).toMatchObject({ languageVersion: ts.ScriptTarget.ES2020 });
});
