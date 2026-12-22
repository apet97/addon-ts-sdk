import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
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
  await mkdir(target, { recursive: true });
  await cp(join(folder, spec.icon), join(target, spec.icon));
  const result = await generateFromSpec({
    ...dependencies,
    directory: target,
    spec: { ...spec, key: key ?? identity.key, name: name ?? identity.name },
  });
  // The written handlers replace the generated stubs, as a person's files do.
  await cp(folder, target, {
    recursive: true,
    filter: (source) => relative(folder, source) !== workflowFiles.spec,
  });
  await writeFile(
    join(target, invariantsTest),
    await formatted(invariantsTest, invariantsTestSource(spec.store)),
  );
  if (request !== undefined)
    await writeFile(
      join(target, workflowFiles.request),
      await formatted(workflowFiles.request, requestText(request)),
    );
  return {
    ...result,
    shape,
    open: result.decisions.filter(({ open }) => open).map(({ id }) => id),
  };
}
