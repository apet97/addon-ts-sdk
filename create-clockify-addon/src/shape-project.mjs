import { cp, readFile, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { refuse } from "./schema.mjs";
import {
  identityOf,
  requireEmpty,
  requestText,
  shapeFolder,
  shapes,
} from "./shapes.mjs";
import { generateFromSpec } from "./spec.mjs";
import { formatted } from "./text.mjs";
import { workflowFiles } from "./approval.mjs";

/** Create a working add-on from a shape: its files, and what the generator writes for its spec. */
export async function createFromShape({
  directory,
  shape,
  key,
  name,
  request,
  ...dependencies
}) {
  if (!shapes.some((known) => known.name === shape))
    refuse(
      "E_SHAPE",
      String(shape),
      `Expected one of ${shapes.map((known) => known.name).join(", ")}.`,
    );
  const target = resolve(directory);
  await requireEmpty(
    target,
    "E_SPEC_TARGET",
    "Create an add-on from a shape in a new or empty directory.",
  );
  const folder = shapeFolder(shape);
  const spec = JSON.parse(
    await readFile(join(folder, workflowFiles.spec), "utf8"),
  );
  const identity = identityOf(target);
  const text = request === undefined ? undefined : requestText(request);
  // It refuses a wrong option before it writes. So do the lines above, and the corrected command finds no files.
  const result = await generateFromSpec({
    ...dependencies,
    directory: target,
    source: folder,
    spec: { ...spec, key: key ?? identity.key, name: name ?? identity.name },
  });
  // The written handlers replace the generated stubs, as a person's files do.
  await cp(folder, target, {
    recursive: true,
    filter: (source) => relative(folder, source) !== workflowFiles.spec,
  });
  if (text !== undefined)
    await writeFile(
      join(target, workflowFiles.request),
      await formatted(workflowFiles.request, text),
    );
  // The project has its invariants now, so it gets their test, and its lint and its type check read them. It has its
  // request too, which can raise questions that the shape does not have.
  const { decisions } = await generateFromSpec({
    ...dependencies,
    directory: target,
  });
  return {
    ...result,
    decisions,
    shape,
    open: decisions.filter(({ open }) => open).map(({ id }) => id),
  };
}
