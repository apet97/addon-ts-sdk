import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";

/**
 * A project that several tests of a file start from and that takes seconds to make. `make` fills a folder once, and
 * each call copies it into the folder of one test, so no test sees what another one changed.
 */
export function madeOnce(make: (directory: string) => Promise<unknown>) {
  let template: string | undefined;
  let made: Promise<string> | undefined;
  const first = async () => {
    template = await mkdtemp(join(tmpdir(), "made-once-"));
    await make(template);
    return template;
  };
  afterAll(async () => {
    if (template) await rm(template, { recursive: true, force: true });
  });
  return async (directory: string) => {
    made ??= first();
    await cp(await made, directory, { recursive: true });
  };
}
