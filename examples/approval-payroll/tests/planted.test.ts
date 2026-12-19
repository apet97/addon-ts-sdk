import assert from "node:assert/strict";
import { cp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import type { CompiledAddon } from "@apet97/clockify-addon-sdk/define";
import {
  checkInvariants,
  formatInvariantReport,
  type InvariantReport,
} from "@apet97/clockify-addon-sdk/testing";
import { payrollInvariants } from "./invariants.js";
import { payrollSink } from "./lab.js";

const root = join(import.meta.dirname, "..");

/** Copy src beside the project so packages still resolve, plant one source change, and check the copy. */
async function planted(
  file: string,
  original: string,
  replacement: string,
): Promise<InvariantReport> {
  const copy = join(root, `.planted-${crypto.randomUUID()}`);
  const sink = await payrollSink();
  try {
    await cp(join(root, "src"), join(copy, "src"), { recursive: true });
    const path = join(copy, "src", file);
    const source = await readFile(path, "utf8");
    assert.equal(
      source.split(original).length,
      2,
      `${file} must contain the planted line once.`,
    );
    await writeFile(path, source.replace(original, replacement));
    const { addon } = (await import(
      pathToFileURL(join(copy, "src/generated/addon.ts")).href
    )) as {
      addon: CompiledAddon;
    };
    return await checkInvariants({
      ...payrollInvariants(sink),
      addon,
      runs: 12,
    });
  } finally {
    await sink.close();
    await rm(copy, { recursive: true, force: true });
  }
}

function broke(report: InvariantReport, invariant: string) {
  assert.equal(report.ok, false, "The planted bug went unnoticed.");
  assert.equal(
    report.failures[0]?.invariant,
    invariant,
    formatInvariantReport(report),
  );
}

test("ignoring a change to approved time breaks the approved-value invariant", async () => {
  broke(
    await planted(
      "lib/periods.ts",
      '  if (digest === period.digest) return "unchanged";',
      '  return "unchanged";',
    ),
    "an approved value never changes silently",
  );
});

test("treating a lost 5xx answer as a refusal sends a week twice", async () => {
  broke(
    await planted(
      "lib/destination.ts",
      '? { status: "possibly-committed", cause: `HTTP ${answer.status}` }',
      '? { status: "refused", reason: `HTTP ${answer.status}` }',
    ),
    "an export is sent once per period",
  );
});

test("letting the approver confirm their own approval breaks the authorised-person invariant", async () => {
  broke(
    await planted(
      "lib/people.ts",
      "      return userId === approvedBy\n",
      "      return userId === approvedBy && false\n",
    ),
    "every stage transition is by an authorised person",
  );
});

test("a batch that drops the first approved line breaks the export invariant", async () => {
  broke(
    await planted(
      "lib/destination.ts",
      "    lines: period.lines.map(",
      "    lines: period.lines.slice(1).map(",
    ),
    "an export carries exactly the lines a manager approved and payroll confirmed",
  );
});
