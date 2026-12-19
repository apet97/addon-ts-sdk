import assert from "node:assert/strict";
import { cp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const root = join(import.meta.dirname, "..");

/**
 * Copy src beside the project so packages still resolve, plant one change in `file`, and show that `check`, given the
 * copy's `module`, fails with an assertion.
 */
export async function plantBreaks<M>(
  file: string,
  original: string,
  replacement: string,
  module: string,
  check: (planted: M) => Promise<unknown>,
) {
  const copy = join(root, `.planted-${crypto.randomUUID()}`);
  try {
    await cp(join(root, "src"), join(copy, "src"), { recursive: true });
    const path = join(copy, "src", file);
    const source = await readFile(path, "utf8");
    assert.equal(source.split(original).length, 2, `${file}: ${original}`);
    await writeFile(path, source.replace(original, replacement));
    const planted = (await import(
      pathToFileURL(join(copy, "src", module)).href
    )) as M;
    await assert.rejects(check(planted), assert.AssertionError);
  } finally {
    await rm(copy, { recursive: true, force: true });
  }
}
