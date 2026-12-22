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
import {
  invariantsTest,
  invariantsTestSource,
  workflowFiles,
} from "./workflow.mjs";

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
  // The project has its invariants now, so its lint and its type check read them.
  await generateFromSpec({ ...dependencies, directory: target });
  await writeFile(
    join(target, invariantsTest),
    await formatted(invariantsTest, invariantsTestSource(spec.store)),
  );
  if (text !== undefined)
    await writeFile(
      join(target, workflowFiles.request),
      await formatted(workflowFiles.request, text),
    );
  return {
    ...result,
    shape,
    open: result.decisions.filter(({ open }) => open).map(({ id }) => id),
  };
}
