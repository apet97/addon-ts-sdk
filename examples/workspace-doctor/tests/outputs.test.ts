// Planted changes to what the doctor says or shows: each breaks the rule that compares the answer and the page with
// the records the doctor read.
import assert from "node:assert/strict";
import { cp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import type { CompiledAddon } from "@apet97/clockify-addon-sdk/define";
import {
  checkInvariants,
  formatInvariantReport,
} from "@apet97/clockify-addon-sdk/testing";
import {
  doctorInvariants,
  PLANTABLE,
  type DoctorOptions,
} from "./invariants.js";

const root = join(import.meta.dirname, "..");
const RULE = "the answer and the page say what the doctor read";

async function planted(
  file: string,
  original: string,
  replacement: string,
  rules: readonly string[] = [RULE],
  options: DoctorOptions = {},
) {
  const copy = join(root, `.planted-${crypto.randomUUID()}`);
  try {
    await cp(join(root, "src"), join(copy, "src"), { recursive: true });
    const path = join(copy, "src", file);
    const source = await readFile(path, "utf8");
    assert.equal(source.split(original).length, 2, `${file}: ${original}`);
    await writeFile(path, source.replace(original, replacement));
    const { addon } = (await import(
      pathToFileURL(join(copy, "src/generated/addon.ts")).href
    )) as { addon: CompiledAddon };
    // Every cause planted, asked about anything, so every kind of record is cited. The workspace is in USD, so
    // a doctor that names EUR for every amount is caught.
    const report = await checkInvariants({
      addon,
      ...doctorInvariants(addon, {
        plant: () => new Set(PLANTABLE),
        symptoms: ["any"],
        ...options,
      }),
      setting: { currency: "USD" },
      faults: [],
      runs: 1,
    });
    assert.equal(report.ok, false, "The planted change went unnoticed.");
    assert.ok(
      rules.includes(report.failures[0]?.invariant ?? ""),
      formatInvariantReport(report),
    );
  } finally {
    await rm(copy, { recursive: true, force: true });
  }
}

for (const [why, file, original, replacement] of [
  [
    "an entry's start in UTC",
    "lib/diagnose.ts",
    "${when(entry.start, zone)}",
    '${when(entry.start, "UTC")}',
  ],
  [
    "a project rate without its currency",
    "lib/diagnose.ts",
    'money(project.hourlyRate) + "/h"',
    'money(project.hourlyRate).slice(0, -4) + "/h"',
  ],
  [
    "durations without a leading zero",
    "lib/words.ts",
    'String(rest).padStart(2, "0")',
    "String(rest)",
  ],
  [
    "durations truncated to the minute",
    "lib/words.ts",
    "Math.round(Math.abs(seconds) / 60)",
    "Math.floor(Math.abs(seconds) / 60)",
  ],
  [
    "every amount in EUR",
    "lib/words.ts",
    "${toMajor(amount).toFixed(2)} ${currency}",
    "${toMajor(amount).toFixed(2)} EUR",
  ],
  [
    "the rounding minutes as the mode",
    "lib/read.ts",
    '${text(record(settings.round).minutes) ?? "?"} minutes',
    '${text(record(settings.round).round) ?? "?"} minutes',
  ],
  [
    "the settings read counted twice",
    "lib/read.ts",
    'log("workspaces.get", "workspace settings", 1)',
    'log("workspaces.get", "workspace settings", 2)',
  ],
  [
    "the ID of a project instead of its name",
    "lib/read.ts",
    "`project ${name}`",
    "`project ${projectId}`",
  ],
  [
    "a message that is not the answer",
    "handlers/actions.diagnose.ts",
    "return { message: diagnosis.answer,",
    'return { message: diagnosis.answer.split("\\n\\n")[0],',
  ],
  [
    "the record counts left off the page",
    "handlers/components.doctor.ts",
    '{ label: "Records", value: (read) => read.records }',
    '{ label: "Records", value: () => "" }',
  ],
  [
    "the page's period ending a day early",
    "handlers/components.doctor.ts",
    "${diagnosis.window.to}",
    "${diagnosis.window.from}",
  ],
] as const)
  test(`a doctor that shows ${why} breaks "${RULE}"`, () =>
    planted(file, original, replacement));

const NAMED = "it names each planted cause, or says what it could not read";

// Inputs the doctor reads that change what it names: the billable flag, a missing entry rate, and the member's own
// rate on a project, which is the current rate when set.
for (const [why, file, original, replacement, options] of [
  [
    "every entry as billable",
    "lib/read.ts",
    "billable: row.billable === true,",
    "billable: true,",
    {},
  ],
  [
    "a billable entry without a rate as priced",
    "lib/diagnose.ts",
    "(entry) => entry.billable && entry.hourlyRate === null,",
    "(entry) => entry.billable && entry.hourlyRate === undefined,",
    {},
  ],
  [
    "the project's rate where the member has their own",
    "lib/diagnose.ts",
    "project.memberRates[snapshot.subject.id] ??\n    project.hourlyRate ??",
    "project.hourlyRate ??",
    {
      memberRate: () => true,
      // No rate changed, so reading the project's rate names a change that did not happen.
      plant: () =>
        new Set(PLANTABLE.filter((cause) => cause !== "rate-change")),
    },
  ],
  // Seed 1 installs the add-on as an admin in America/New_York, where none of the member's entries starts on another
  // day than in the member's America/Los_Angeles; read as UTC, the late entry does.
  [
    "the asking admin's time zone as UTC",
    "lib/diagnose.ts",
    "const theirs = viewer?.timeZone;",
    'const theirs = viewer?.timeZone && "UTC";',
    {},
  ],
  [
    "timeRoundingInReports as always true",
    "lib/read.ts",
    "? settings.timeRoundingInReports\n",
    "? true\n",
    { roundingInReports: () => false },
  ],
  [
    "every rounding step as 15 minutes",
    "lib/read.ts",
    "const step = Number(minutes);",
    "const step = 15;",
    { roundMinutes: () => "10" },
  ],
  [
    "the period's first day as a fixed date",
    "lib/read.ts",
    "start: startOfDayIn(question.from, timeZone),",
    'start: startOfDayIn("2026-03-02", timeZone),',
    { period: () => 1 },
  ],
  [
    "the period's last day as a fixed date",
    "lib/read.ts",
    "end: startOfDayIn(nextDay(question.to), timeZone),",
    'end: startOfDayIn(nextDay("2026-03-10"), timeZone),',
    { period: () => 1 },
  ],
] as const)
  test(`a doctor that reads ${why} breaks an invariant`, () =>
    planted(file, original, replacement, [NAMED, RULE], options));
