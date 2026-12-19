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

// The kit already deletes every workspace_id row before the removal handler runs, so the planted
// removal writes a row back: it marks the workspace inactive instead of deleting it.
test("a removal that only marks the workspace inactive breaks the cleanup invariant", async () => {
  const report = await planted(
    "lib/ledger.ts",
    "    TABLES.map((table) =>\n      sql(`DELETE FROM ${table} WHERE workspace_id = ?`, [workspaceId]),\n    ),",
    "    [\n      sql(\n        \"INSERT INTO ledger_workspaces (workspace_id, name, active, minimum_minutes, backfilled_users, backfill_total) VALUES (?, '', 0, 0, 0, 0) ON CONFLICT (workspace_id) DO UPDATE SET active = 0\",\n        [workspaceId],\n      ),\n    ],",
  );
  assert.equal(report.ok, false);
  assert.equal(report.failures[0]?.invariant, INVARIANT_UNINSTALL_DATA);
});

test("a ledger that records the wrong person breaks the match with Clockify", async () => {
  const report = await planted(
    "lib/ledger.ts",
    "        entry.userId,\n        entry.seconds,",
    "        workspaceId,\n        entry.seconds,",
  );
  assert.equal(report.ok, false);
  assert.equal(
    report.failures[0]?.invariant,
    "after a reconcile the ledger matches Clockify",
  );
});

test("minutes rounded to the nearest minute break the minutes invariant", async () => {
  const report = await planted(
    "lib/ledger.ts",
    "Math.ceil(seconds / 60)",
    "Math.round(seconds / 60)",
  );
  assert.equal(report.ok, false);
  assert.equal(report.failures[0]?.invariant, "minutes round each entry up");
});

test("a ledger that ignores the admin's minimum breaks the match with Clockify", async () => {
  const report = await planted(
    "lib/ledger.ts",
    "  if (entry.seconds < (await minimumSeconds(db, workspaceId)))",
    "  if (entry.seconds < 0)",
  );
  assert.equal(report.ok, false);
  assert.ok(
    [
      "after a reconcile the ledger matches Clockify",
      "the page shows Clockify's finished entries and hours",
    ].includes(report.failures[0]?.invariant ?? ""),
    JSON.stringify(report.failures[0]),
  );
});

test("a running entry recorded as zero seconds breaks the match with Clockify", async () => {
  const report = await planted(
    "lib/ledger.ts",
    "  if (!end) return;",
    "  if (!end) return { id: fields.id, userId: fields.userId, seconds: 0 };",
  );
  assert.equal(report.ok, false);
  assert.ok(
    [
      "after a reconcile the ledger matches Clockify",
      "the page shows Clockify's finished entries and hours",
    ].includes(report.failures[0]?.invariant ?? ""),
    report.failures[0]?.invariant,
  );
});

for (const [why, original, replacement] of [
  [
    "counts one entry too many",
    "${String(entries)} finished",
    "${String(entries + 1)} finished",
  ],
  [
    "rounds the hours down",
    "(seconds / 3600).toFixed(2)",
    "Math.floor(seconds / 3600).toFixed(2)",
  ],
] as const)
  test(`a page that ${why} breaks the page invariant`, async () => {
    const report = await planted(
      "handlers/components.ledger.ts",
      original,
      replacement,
    );
    assert.equal(report.ok, false);
    assert.equal(
      report.failures[0]?.invariant,
      "the page shows Clockify's finished entries and hours",
    );
  });
