// The reference solutions hold only what a person wrote: the spec, the handlers and the tests. The generator writes
// the other files of a project, so git does not keep them.
import { execFile } from "node:child_process";
import { cpSync, existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

const solutions = join(import.meta.dirname, "..", "solutions");

/**
 * Build the solution `kind` of a task in `destination`: generate the project from its spec with the
 * create-clockify-addon in the node_modules of `root`, then put the written files on top. A raw solution has no spec
 * and is only copied. A wrong solution without a spec is the platform solution with other handlers.
 */
export async function buildSolution(task, kind, destination, root) {
  const own = join(solutions, task, kind);
  const layers = [own];
  if (kind === "wrong" && !existsSync(join(own, "addon.spec.json")))
    layers.unshift(join(solutions, task, "platform"));
  const spec = join(layers[0], "addon.spec.json");
  if (existsSync(spec)) {
    mkdirSync(destination, { recursive: true });
    const creator = "node_modules/create-clockify-addon/bin";
    await promisify(execFile)(process.execPath, [
      join(root, creator, "create-clockify-addon.mjs"),
      resolve(destination),
      "--spec",
      spec,
    ]);
  }
  for (const layer of layers) cpSync(layer, destination, { recursive: true });
}
