// Each bug of tests/planted.json is planted in a copy of src, and one of the rules finds it.
import assert from "node:assert/strict";
import { cp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import {
  redefineAddon,
  type CompiledAddon,
} from "@apet97/clockify-addon-sdk/define";
import {
  checkInvariants,
  formatInvariantReport,
} from "@apet97/clockify-addon-sdk/testing";
import { tokenCodec } from "../src/generated/codec.js";
import { invariants } from "../workflow/invariants.js";
import planted from "./planted.json" with { type: "json" };

const root = join(import.meta.dirname, "..");
/** Only tests/reminders.test.ts keeps one profile back, so it finds this bug and no rule does. */
const FOUND_BY_TEST =
  "a manager whose profile nobody has read yet counts as away";
const rules: readonly string[] = [
  ...invariants.invariants,
  ...invariants.settled,
].map(({ name }) => name);

for (const { bug, file, from, to } of planted.filter(
  ({ bug }) => bug !== FOUND_BY_TEST,
))
  test(`a rule finds the bug: ${bug}`, async (t) => {
    const copy = join(root, `.planted-${crypto.randomUUID()}`);
    try {
      await cp(join(root, "src"), join(copy, "src"), { recursive: true });
      const path = join(copy, file);
      const source = await readFile(path, "utf8");
      assert.equal(source.split(from).length, 2, `${file}: ${from}`);
      await writeFile(
        path,
        source.replace(from, () => to),
      );
      const { addon } = (await import(
        pathToFileURL(join(copy, "src/generated/addon.ts")).href
      )) as { addon: CompiledAddon };
      const report = await checkInvariants({
        addon: redefineAddon(addon, { runtime: "node", store: "sqlite" }),
        env: { codec: tokenCodec(Buffer.alloc(32, "key").toString("base64")) },
        ...invariants,
      });
      const [failure] = report.failures;
      // An error that ends the run is no broken rule.
      assert.ok(
        failure && rules.includes(failure.invariant),
        formatInvariantReport(report),
      );
      t.diagnostic(`${failure.invariant}: ${failure.message}`);
    } finally {
      await rm(copy, { recursive: true, force: true });
    }
  });
