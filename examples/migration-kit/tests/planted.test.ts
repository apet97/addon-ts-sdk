import assert from "node:assert/strict";
import {
  cpSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { Addon } from "./lab.js";
import { crashInvariant, faultInvariant } from "./invariants.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** Copy the add-on, apply one textual change to one file, and load the changed add-on. */
async function planted(
  name: string,
  file: string,
  from: string,
  to: string,
): Promise<Addon> {
  const directory = `${ROOT}.planted/${name}`;
  rmSync(directory, { recursive: true, force: true });
  mkdirSync(directory, { recursive: true });
  cpSync(`${ROOT}src`, `${directory}/src`, { recursive: true });
  const path = `${directory}/src/${file}`;
  const source = readFileSync(path, "utf8");
  assert.ok(source.includes(from), `The planted change applies to ${file}.`);
  writeFileSync(path, source.replace(from, to));
  const module = (await import(`${directory}/src/generated/addon.ts`)) as {
    addon: Addon;
  };
  return module.addon;
}

test("planted bug: an uncertain receipt sent again without a read-back breaks the crash invariant", async (t) => {
  t.after(() => rmSync(`${ROOT}.planted`, { recursive: true, force: true }));
  const addon = await planted(
    "resend-uncertain",
    "lib/engine.ts",
    'receipt?.state === "sending" ||\n      receipt?.state === "possibly-committed"',
    "false",
  );
  const result = await crashInvariant(addon);
  assert.notDeepEqual(
    result.duplicates,
    [],
    "The planted bug writes a row twice.",
  );
});

test("planted bug: a lost answer treated as a refusal breaks the no-duplicate invariant under faults", async (t) => {
  t.after(() => rmSync(`${ROOT}.planted`, { recursive: true, force: true }));
  const addon = await planted(
    "uncertain-as-pending",
    "lib/engine.ts",
    'await save(key, { ...sending, state: "possibly-committed" }, current);\n          return "uncertain";',
    'current = await save(key, { ...sending, attempts: attempts - 1, state: "pending" }, current);\n          continue;',
  );
  const result = await faultInvariant(2, "csv", addon);
  assert.notDeepEqual(
    result.duplicates,
    [],
    "The planted bug writes a row twice.",
  );
});
