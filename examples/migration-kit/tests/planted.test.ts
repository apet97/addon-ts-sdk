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
import {
  checkInvariants,
  formatInvariantReport,
} from "@apet97/clockify-addon-sdk/testing";
import type { Addon } from "./lab.js";
import { INVARIANTS, migrationInvariants } from "./invariants.js";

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

async function broke(addon: Addon, invariant: string) {
  const report = await checkInvariants({
    addon,
    ...migrationInvariants,
    runs: 8,
  });
  assert.equal(report.ok, false, "The planted bug went unnoticed.");
  assert.equal(
    report.failures[0]?.invariant,
    invariant,
    formatInvariantReport(report),
  );
}

test("planted bug: an uncertain send treated as absent without a read-back writes a row twice after a crash", async (t) => {
  t.after(() => rmSync(`${ROOT}.planted`, { recursive: true, force: true }));
  const addon = await planted(
    "resend-uncertain",
    "lib/engine.ts",
    "readBack: (stored, prior) =>\n          settle(prior.reason, () => search(markerOf(stored))),",
    'readBack: () => ({ status: "absent", confirmed: true }),',
  );
  await broke(addon, INVARIANTS.once);
});

test("planted bug: a lost answer treated as not sent writes a row twice under faults", async (t) => {
  t.after(() => rmSync(`${ROOT}.planted`, { recursive: true, force: true }));
  const addon = await planted(
    "uncertain-as-pending",
    "lib/engine.ts",
    'if (outcome.status === "refused")\n    return { status: "refused", reason: NOT_SENT };',
    'return { status: "refused", reason: NOT_SENT };',
  );
  await broke(addon, INVARIANTS.once);
});

test("planted bug: a CSV adapter that ends every entry 15 minutes early breaks the source invariant", async (t) => {
  t.after(() => rmSync(`${ROOT}.planted`, { recursive: true, force: true }));
  const addon = await planted(
    "csv-short-end",
    "lib/adapters/csv.ts",
    "end: iso(end),",
    "end: iso(end - 15 * 60_000),",
  );
  await broke(addon, INVARIANTS.source);
});

test("planted bug: a final check that counts a minute more per row on both sides breaks the totals invariant", async (t) => {
  const addon = await planted(
    "totals-minute",
    "lib/source.ts",
    "  return Math.round((Date.parse(entry.end) - Date.parse(entry.start)) / 1_000);",
    "  return Math.round((Date.parse(entry.end) - Date.parse(entry.start)) / 1_000) + 60;",
  );
  t.after(() => rmSync(`${ROOT}.planted`, { recursive: true, force: true }));
  await broke(addon, INVARIANTS.totals);
});

test("planted bug: a project the import creates as private breaks the source invariant", async (t) => {
  t.after(() => rmSync(`${ROOT}.planted`, { recursive: true, force: true }));
  const addon = await planted(
    "private-project",
    "lib/clockify.ts",
    "clockify.projects.create({ name, isPublic: true })",
    "clockify.projects.create({ name, isPublic: false })",
  );
  await broke(addon, INVARIANTS.source);
});

test("planted bug: a read that ignores the admin's time zone breaks the source invariant", async (t) => {
  t.after(() => rmSync(`${ROOT}.planted`, { recursive: true, force: true }));
  const addon = await planted(
    "zone-ignored",
    "handlers/actions.read.ts",
    'const timeZone = text(body.timeZone) || "UTC";',
    'const timeZone = "UTC";',
  );
  await broke(addon, INVARIANTS.source);
});

test("planted bug: Harvest days that start at 09:00 UTC in any zone break the source invariant", async (t) => {
  t.after(() => rmSync(`${ROOT}.planted`, { recursive: true, force: true }));
  const addon = await planted(
    "harvest-utc-day",
    "lib/adapters/harvest.ts",
    "wallClock(row.spent_date, DAY_START_MINUTES, timeZone);",
    'wallClock(row.spent_date, DAY_START_MINUTES, "UTC");',
  );
  await broke(addon, INVARIANTS.source);
});
