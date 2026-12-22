import { register } from "node:module";
import { isMainThread } from "node:worker_threads";
import { pathToFileURL } from "node:url";

/**
 * Preloaded after tsx, for the invariants of a request that has no package.json and no node_modules yet. A package
 * that does not resolve from the file that imports it resolves beside the creator, or from the folder that the
 * command ran in. A TypeScript file is an ES module, as it is in the generated project.
 */
export async function resolve(name, context, next) {
  const found = await located(name, context, next);
  return /\.ts(?:\?|$)/.test(found.url)
    ? { ...found, format: "module" }
    : found;
}

async function located(name, context, next) {
  try {
    return await next(name, context);
  } catch (error) {
    if (error.code !== "ERR_MODULE_NOT_FOUND" || /^[./]|^\w+:/.test(name))
      throw error;
    for (const parentURL of [
      import.meta.url,
      pathToFileURL("package.json").href,
    ]) {
      const found = await next(name, { ...context, parentURL }).catch(() => {});
      if (found) return found;
    }
    throw error;
  }
}

if (isMainThread) register(import.meta.url);
