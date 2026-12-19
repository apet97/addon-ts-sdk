import assert from "node:assert/strict";
import { cp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import {
  checkInvariants,
  INVARIANT_UNINSTALL_DATA,
  type InvariantReport,
} from "@apet97/clockify-addon-sdk/testing";
import type { CompiledAddon } from "@apet97/clockify-addon-sdk/define";
import { ledgerInvariants } from "./invariants.js";

const root = join(import.meta.dirname, "..");

/** Copy src beside the project so packages still resolve, apply one source change, and check the copy. */
async function planted(
  file: string,
  original: string,
  replacement: string,
): Promise<InvariantReport> {
  const copy = join(root, `.planted-${crypto.randomUUID()}`);
  try {
    await cp(join(root, "src"), join(copy, "src"), { recursive: true });
    const path = join(copy, "src", file);
    const source = await readFile(path, "utf8");
    assert.ok(
      source.includes(original),
      `${file} no longer contains the planted line.`,
    );
    await writeFile(path, source.replace(original, replacement));
    const { addon } = (await import(
      pathToFileURL(join(copy, "src/generated/addon.ts")).href
    )) as { addon: CompiledAddon };
    return await checkInvariants({ addon, ...ledgerInvariants, runs: 12 });
  } finally {
    await rm(copy, { recursive: true, force: true });
  }
}

test("a removal that forgets to lower the total breaks the total invariant", async () => {
  const report = await planted(
    "lib/ledger.ts",
    "seconds = seconds - ${STORED_SECONDS}, entries = entries - ${STORED_COUNT}",
    "seconds = seconds - 0 * ${STORED_SECONDS}, entries = entries - 0 * ${STORED_COUNT}",
  );
  assert.equal(report.ok, false);
  assert.equal(
    report.failures[0]?.invariant,
    "the total equals the sum of the ledger",
  );
});

test("a reconcile that never removes rows breaks the match with Clockify", async () => {
  const report = await planted(
    "lib/ledger.ts",
    "    if (!listed.has(id)) await remove(db, workspaceId, id);",
    "",
  );
  assert.equal(report.ok, false);
  assert.equal(
    report.failures[0]?.invariant,
    "after a reconcile the ledger matches Clockify",
  );
});

test("a removal that keeps the totals table breaks the cleanup invariant", async () => {
  const report = await planted("lib/ledger.ts", '  "ledger_totals",\n', "");
  assert.equal(report.ok, false);
  assert.equal(report.failures[0]?.invariant, INVARIANT_UNINSTALL_DATA);
});
