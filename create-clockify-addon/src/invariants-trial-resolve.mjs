import { existsSync } from "node:fs";
import { register } from "node:module";
import { join, relative, sep } from "node:path";
import { isMainThread } from "node:worker_threads";
import { fileURLToPath, pathToFileURL } from "node:url";

/**
 * Preloaded after tsx, for the invariants of a request that has no package.json and no node_modules yet. A package
 * that does not resolve from the file that imports it resolves beside the creator, or from the folder that the
 * command ran in. A file that `generate` will write to src loads from the copy in the scratch folder. A TypeScript
 * file is an ES module, as it is in the generated project.
 */
export async function resolve(name, context, next) {
  const found = await located(generated(name, context), context, next);
  return /\.ts(?:\?|$)/.test(found.url)
    ? { ...found, format: "module" }
    : found;
}

// Read before the invariants run, which use the folder of the project.
const command = pathToFileURL("package.json").href;
let folders;
export function initialize(data) {
  folders = data;
}

/** The copy of a file that `generate` writes, or the project's own file for an import from such a copy. */
function generated(name, { parentURL }) {
  if (!/^\.{0,2}\//.test(name) || !parentURL?.startsWith("file:")) return name;
  const file = fileURLToPath(new URL(name, parentURL)).replace(/\.js$/, ".ts");
  for (const base of folders) {
    const path = relative(base, file);
    if (!path.startsWith("src" + sep)) continue;
    const found = folders
      .map((folder) => join(folder, path))
      .find((candidate) => existsSync(candidate));
    if (found) return pathToFileURL(found).href;
  }
  return name;
}

async function located(name, context, next) {
  try {
    return await next(name, context);
  } catch (error) {
    if (error.code !== "ERR_MODULE_NOT_FOUND" || /^[./]|^\w+:/.test(name))
      throw error;
    for (const parentURL of [
      pathToFileURL(join(folders[1], "package.json")).href,
      import.meta.url,
      command,
    ]) {
      const found = await next(name, { ...context, parentURL }).catch(() => {});
      if (found) return found;
    }
    throw error;
  }
}

// The scratch folder comes first: its copies are what the current spec generates.
if (isMainThread) {
  const [directory, scratch] = process.argv.slice(-2);
  register(import.meta.url, { data: [scratch, directory] });
}
