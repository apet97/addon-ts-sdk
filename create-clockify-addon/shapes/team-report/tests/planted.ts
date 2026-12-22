import assert from "node:assert/strict";
import { cp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { CompiledAddon } from "@apet97/clockify-addon-sdk/define";
import {
  checkInvariants,
  formatInvariantReport,
  type CheckInvariantsOptions,
  type InvariantReport,
} from "@apet97/clockify-addon-sdk/testing";
import { tokenCodec } from "../src/generated/codec.js";

const root = join(import.meta.dirname, "..");
const codec = tokenCodec(
  Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64"),
);

/** Copy src beside the project so packages still resolve, apply one source change, and check the copy. */
export async function planted(
  suite: Omit<CheckInvariantsOptions, "addon">,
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
    return await checkInvariants({ addon, env: { codec }, ...suite });
  } finally {
    await rm(copy, { recursive: true, force: true });
  }
}

/** Fail unless the report shows a violation of one of these invariants. */
export function broke(report: InvariantReport, ...invariants: string[]) {
  assert.equal(report.ok, false, "The planted bug went unnoticed.");
  assert.ok(
    invariants.includes(report.failures[0]?.invariant ?? ""),
    formatInvariantReport(report),
  );
}
