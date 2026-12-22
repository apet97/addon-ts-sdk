import assert from "node:assert/strict";
import { cp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import {
  checkInvariants,
  INVARIANT_UNINSTALL_DATA,
  type CheckInvariantsOptions,
  type InvariantReport,
} from "@apet97/clockify-addon-sdk/testing";
import type { CompiledAddon } from "@apet97/clockify-addon-sdk/define";
import { ledgerInvariants, ledgerUpgrade } from "./invariants.js";

const root = join(import.meta.dirname, "..");

/** Copy src beside the project so packages still resolve, apply one source change, and check the copy. */
async function planted(
  file: string,
  original: string,
  replacement: string,
  upgrade?: CheckInvariantsOptions["upgrade"],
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
    return await checkInvariants({
      addon,
      ...ledgerInvariants,
      ...(upgrade && { upgrade }),
      runs: 12,
    });
  } finally {
    await rm(copy, { recursive: true, force: true });
  }
}

// The kit already deletes every workspace_id row before the removal handler runs, so the planted
// removal writes a row back: it marks the workspace inactive instead of deleting it.
test("a removal that only marks the workspace inactive breaks the cleanup invariant", async () => {
  const report = await planted(
    "lib/ledger.ts",
    `sql("DELETE FROM ledger_workspaces WHERE workspace_id = ?", [workspaceId])`,
    `sql("INSERT INTO ledger_workspaces (workspace_id, name, active, minimum_minutes, backfilled_users, backfill_total) VALUES (?, '', 0, 0, 0, 0)", [workspaceId])`,
  );
  assert.equal(report.ok, false);
  assert.equal(report.failures[0]?.invariant, INVARIANT_UNINSTALL_DATA);
});

test("an upgrade that drops the old ledger without copying it breaks the upgrade invariant", async () => {
  const report = await planted(
    "generated/addon.ts",
    "FROM ledger_entries",
    "FROM ledger_entries WHERE 1 = 0",
    ledgerUpgrade(3),
  );
  assert.equal(report.ok, false);
  assert.equal(
    report.failures[0]?.invariant,
    "an upgrade keeps every stored entry",
  );
});

const PAGE = "the page shows Clockify's finished entries and hours";
for (const [why, file, original, replacement, broken] of [
  [
    "counts one entry too many",
    "handlers/components.ledger.ts",
    "${String(entries)} finished",
    "${String(entries + 1)} finished",
    PAGE,
  ],
  [
    "counts deleted entries",
    "lib/ledger.ts",
    " AND gone = 0",
    "",
    "a deleted entry leaves the page at once",
  ],
  [
    "ignores the admin's minimum",
    "lib/ledger.ts",
    "ended_at - started_at >=",
    "ended_at - started_at >= 0 *",
    PAGE,
  ],
  [
    "rounds the hours down",
    "handlers/components.ledger.ts",
    "(seconds / 3600).toFixed(2)",
    "Math.floor(seconds / 3600).toFixed(2)",
    PAGE,
  ],
] as const)
  test(`a page that ${why} breaks an invariant of the page`, async () => {
    const report = await planted(file, original, replacement);
    assert.equal(report.ok, false);
    assert.equal(report.failures[0]?.invariant, broken);
  });
