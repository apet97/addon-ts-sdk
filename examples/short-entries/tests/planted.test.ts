// Each mistake is planted in a copy of src, and the approved rule about the page finds it. The first two show only with
// a minimum that has a fraction.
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
import { invariants } from "../workflow/invariants.js";

const root = join(import.meta.dirname, "..");
const ABOUT_THE_PAGE = invariants.invariants.filter(
  ({ name }) => name === "the admin page shows the short entries",
);
const LIBRARY = "lib/short.ts";
const PAGE = "handlers/components.review.ts";
const MINIMUM = "hoursToMilliseconds(minimumMinutes / 60) / 1000";

for (const [mistake, file, original, replacement] of [
  [
    "a minimum rounded to whole minutes",
    LIBRARY,
    MINIMUM,
    "Math.round(minimumMinutes) * 60",
  ],
  [
    "a minimum of 498.00000000000006 seconds",
    LIBRARY,
    MINIMUM,
    "minimumMinutes * 60",
  ],
  [
    "a page that names a rounded minimum",
    PAGE,
    "String(ctx.settings.minimumMinutes)",
    "String(Math.round(ctx.settings.minimumMinutes))",
  ],
  [
    "a page that takes a minimum of 0 for the default",
    PAGE,
    "String(ctx.settings.minimumMinutes)",
    "String(ctx.settings.minimumMinutes || 5)",
  ],
  [
    "a page without the shortest entry",
    PAGE,
    "items: entries,",
    "items: entries.slice(1),",
  ],
  [
    "a page with the longest entry first",
    PAGE,
    "a.seconds - b.seconds",
    "b.seconds - a.seconds",
  ],
  [
    "a page that shows an ID for the person",
    PAGE,
    "${entry.person}",
    "${entry.entryId}",
  ],
] as const)
  test(`the rule about the page finds ${mistake}`, async () => {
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
      const report = await checkInvariants({
        addon,
        ...invariants,
        invariants: ABOUT_THE_PAGE,
      });
      assert.ok(!report.ok, formatInvariantReport(report));
    } finally {
      await rm(copy, { recursive: true, force: true });
    }
  });
