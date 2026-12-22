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
import { feedInvariants, INVARIANTS } from "./invariants.js";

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
    return await checkInvariants({ addon, ...feedInvariants, runs: 6 });
  } finally {
    await rm(copy, { recursive: true, force: true });
  }
}

function broke(report: InvariantReport, ...invariants: string[]) {
  assert.equal(report.ok, false, "The planted bug went unnoticed.");
  assert.ok(
    invariants.includes(report.failures[0]?.invariant ?? ""),
    formatInvariantReport(report),
  );
}

test("a feed that skips the owner's access check breaks the access invariant", async () => {
  const report = await planted(
    "handlers/links.feed.ts",
    "    !(await ownerHasAccess(",
    "    false &&\n    !(await ownerHasAccess(",
  );
  broke(report, INVARIANTS.access);
});

test("hidden amounts served as zero break the unknown invariant", async () => {
  const report = await planted(
    "lib/measure.ts",
    'if (hidden) return [unknown(metric, "hidden")];',
    'if (hidden) return [{ ...unknown(metric), value: 0, status: "known" }];',
  );
  // On a plan without the money feature the zero also differs from the direct report.
  broke(report, INVARIANTS.unknown, INVARIANTS.same);
});

test("labelling every amount with one currency breaks the currency invariant", async () => {
  const report = await planted(
    "lib/measure.ts",
    "            currency,\n",
    // The first currency is right in a workspace with one, so only an amount in a second one shows the bug.
    "            currency: byCurrency[0]!.currency,\n",
  );
  broke(report, INVARIANTS.currencies);
});

test("a report range that drops the last day breaks the match with a direct report", async () => {
  const report = await planted(
    "lib/measure.ts",
    "`${period.through}T23:59:59.999Z`",
    "`${period.through}T00:00:00.000Z`",
  );
  broke(report, INVARIANTS.same);
});

test("a report always read in UTC breaks the match with a direct report in the feed's zone", async () => {
  const report = await planted(
    "lib/measure.ts",
    "timeZone: period.timeZone,",
    'timeZone: "UTC",',
  );
  broke(report, INVARIANTS.same);
});

test("rows that read money from the time report's group break the match with a direct report", async () => {
  const report = await planted(
    "lib/measure.ts",
    "source: grouped.get(run.measure)?.get(id)?.group,",
    "source: leaf.group,",
  );
  broke(report, INVARIANTS.same);
});

test("rows that serve only their first currency break the currency invariant", async () => {
  const report = await planted(
    "lib/measure.ts",
    "      return money(metric, summary.amountShown, run.source, run.hidden);",
    '      return money(metric, summary.amountShown, run.source, run.hidden).slice(0, level === "row" ? 1 : undefined);',
  );
  broke(report, INVARIANTS.currencies);
});

for (const [ignored, kept] of [
  ["client and user filters", '["projects"]'],
  ["client filter", '["projects", "users"]'],
  ["user filter", '["projects", "clients"]'],
  ["project filter", '["clients", "users"]'],
] as const)
  test(`a feed that ignores its ${ignored} breaks the match with a direct report`, async () => {
    const report = await planted(
      "lib/measure.ts",
      'const ID_FILTERS = ["projects", "clients", "users"] as const;',
      `const ID_FILTERS = ${kept} as const;`,
    );
    broke(report, INVARIANTS.same);
  });

for (const [why, file, original, replacement, ...invariants] of [
  [
    "an old layout version",
    "lib/serialize.ts",
    "layout: LAYOUT_VERSION,",
    "layout: 1,",
    INVARIANTS.same,
  ],
  [
    "value before currency in the columns",
    "lib/serialize.ts",
    '    "currency",\n    "value",',
    '    "value",\n    "currency",',
    INVARIANTS.same,
  ],
  [
    "the feed's ID as its name",
    "handlers/links.feed.ts",
    "    name: feed.name,",
    "    name: feed.id,",
    INVARIANTS.same,
  ],
  [
    "duration in hours",
    "lib/serialize.ts",
    "    unit: cell.unit,",
    '    unit: cell.metric === "duration" ? "hours" : cell.unit,',
    INVARIANTS.same,
  ],
  [
    "unknown values without their reasons",
    "lib/serialize.ts",
    '    reasons: cell.reasons.join(" "),',
    '    reasons: "",',
    INVARIANTS.same,
    INVARIANTS.unknown,
  ],
  [
    "a query without its grouping",
    "lib/serialize.ts",
    "      query: table.query,",
    "      query: { ...table.query, by: [] },",
    INVARIANTS.same,
  ],
  [
    "a metric described by its name only",
    "lib/serialize.ts",
    "map((name) => [name, METRICS[name]])",
    "map((name) => [name, { ...METRICS[name], label: name }])",
    INVARIANTS.same,
  ],
  [
    "one format whatever its default",
    "handlers/links.feed.ts",
    "?? feed.format;",
    '?? "json";',
    INVARIANTS.same,
  ],
] as const)
  test(`a feed that serves ${why} breaks an invariant`, async () => {
    broke(await planted(file, original, replacement), ...invariants);
  });
