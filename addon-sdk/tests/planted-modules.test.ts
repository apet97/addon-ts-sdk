import { spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import * as module from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, it, onTestFinished } from "vitest";

const modules = new URL("../../create-clockify-addon/src/planted/modules.mjs", import.meta.url)
  .href;
const tsx = pathToFileURL(module.createRequire(import.meta.url).resolve("tsx")).href;

it("loads what tsx leaves alone without it, compiles a text once for all copies, and changes no result", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "planted-modules-")));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, "1");
  const log = join(root, "loaded");
  for (const [name, text] of Object.entries({
    "package.json": '{ "type": "module" }',
    "node_modules/plain/package.json": '{ "type": "module", "exports": "./index.js" }',
    "node_modules/plain/index.js": 'export const plain = "plain";',
    // tsx gives an import() of such a CommonJS file its own default export. Node gives the whole of its exports.
    "node_modules/lazy/package.json": '{ "type": "module", "exports": "./index.js" }',
    "node_modules/lazy/index.js":
      'export const lazy = async () => typeof (await import("./old.cjs")).default;',
    "node_modules/lazy/old.cjs":
      'Object.defineProperty(exports, "__esModule", { value: true }); exports.default = "text";',
    "src/own.js": 'export const own = "own";',
    "main.ts": `import { plain } from "plain";
import { lazy } from "lazy";
import { own } from "./src/own.js";
import { other } from "./src/other.js";
enum Kind { Typed = "typed" }
console.log(JSON.stringify([plain, await lazy(), own, other, Kind.Typed]));
console.error(new Error("trace").stack!.split("\\n")[1]);`,
    // The first hooks come last, so a file that ends before them does not reach this list.
    "src/other.ts": "export const other: number = 1;",
    "log.mjs": `import { appendFileSync } from "node:fs";
import * as module from "node:module";
module.registerHooks?.({ load(url, context, next) { appendFileSync(${JSON.stringify(log)}, url + "\\n"); return next(url, context); } });`,
  })) {
    await mkdir(dirname(join(directory, name)), { recursive: true });
    await writeFile(join(directory, name), text);
  }
  const run = async (cwd: string, ...last: string[]) => {
    await writeFile(log, "");
    const imports = [pathToFileURL(join(directory, "log.mjs")).href, tsx, ...last];
    const { stdout, stderr } = spawnSync(
      process.execPath,
      [...imports.map((name) => `--import=${name}`), "main.ts"],
      {
        cwd,
        encoding: "utf8",
        env: { ...process.env, CLOCKIFY_PLANTED_COMPILED: join(root, "compiled") },
      },
    );
    const here = `${pathToFileURL(cwd).href}/`;
    const loaded = (await readFile(log, "utf8"))
      .split("\n")
      .filter((url) => url.startsWith(here))
      .map((url) => url.slice(here.length).split("?")[0]);
    return { shown: stdout, stderr, loaded: [...new Set(loaded)].sort() };
  };
  const before = await run(directory);
  const after = await run(directory, modules);
  expect(after.stderr).toBe(before.stderr);
  expect(JSON.parse(after.shown)).toEqual(["plain", "string", "own", 1, "typed"]);
  expect(after.shown).toBe(before.shown);
  // The copy of the next bug, with the bug in one file.
  const next = join(root, "2");
  await cp(directory, next, { recursive: true });
  await writeFile(join(next, "src/other.ts"), "export const other: number = 2;");
  const bug = await run(next, modules);
  expect(JSON.parse(bug.shown)).toEqual(["plain", "string", "own", 2, "typed"]);
  // The text was compiled in the first copy, and a trace still names the file of this one.
  expect(bug.stderr).toContain(`${join(next, "main.ts")}:7:`);
  // Before 22.15 node cannot do this, and tsx loads everything.
  if (!("registerHooks" in module)) return;
  const without = ({ loaded }: typeof before) =>
    before.loaded.filter((name) => !loaded.includes(name));
  expect(without(after)).toEqual(["node_modules/plain/index.js"]);
  expect(without(bug)).toEqual(["main.ts", "node_modules/plain/index.js"]);
});
