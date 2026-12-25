// Loaded into each test process of a planted-bug run after the project's own loader. A check starts hundreds of processes,
// and much of each start is tsx: it reads every file of every package although it changes none of them, and it compiles the
// project's files again for each copy although only one of them differs. Here a plain ES module of a package goes to node,
// and what tsx made of a TypeScript file is kept for the next copy with the same text. Everything else stays with tsx.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
// A named import fails to load on a node without `registerHooks`, before 22.15. There tsx loads everything.
import * as module from "node:module";
import { basename, join, sep } from "node:path";
import { fileURLToPath } from "node:url";

const own = process.cwd() + sep;
const kept = process.env.CLOCKIFY_PLANTED_COMPILED;

/** A file of a package that tsx would give to node as it is. It rewrites only `import()`. */
function plain(file, { format }) {
  if (format !== "module" || !/\.m?js$/.test(file)) return;
  const source = readFileSync(file, "utf8");
  if (!/\bimport\s*\(/.test(source))
    return { format, source, shortCircuit: true };
}

/** The source map at the end names the file by its place beside the module, so an error trace names the file of each copy. */
const movable = (source, file) =>
  source.replace(
    /(?<=\n\/\/# sourceMappingURL=data:application\/json;base64,)\S+\s*$/,
    (map) =>
      Buffer.from(
        JSON.stringify({
          ...JSON.parse(Buffer.from(map, "base64")),
          sources: [basename(file)],
        }),
      ).toString("base64"),
  );

/** What tsx makes of a TypeScript file of the copy: from an earlier copy with the same text, or from `compile`. */
function compiled(file, compile) {
  const name = createHash("sha256")
    .update(`${file.slice(own.length)}\0`)
    .update(readFileSync(file))
    .digest("hex");
  const path = join(kept, name);
  try {
    const source = readFileSync(path, "utf8");
    return { format: "module", source, shortCircuit: true };
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const result = compile();
  if (result.format === "module") {
    // Several processes can write the same file at once, and none may read a part of it.
    mkdirSync(kept, { recursive: true });
    writeFileSync(
      `${path}.${process.pid}`,
      movable(String(result.source), file),
    );
    renameSync(`${path}.${process.pid}`, path);
  }
  return result;
}

module.registerHooks?.({
  load(url, context, next) {
    const load = () => next(url, context);
    if (!/^file:[^?#]*$/.test(url)) return load();
    const file = fileURLToPath(url);
    if (!file.startsWith(own) || file.includes(`${sep}node_modules${sep}`))
      return plain(file, context) ?? load();
    return kept && file.endsWith(".ts") ? compiled(file, load) : load();
  },
});
