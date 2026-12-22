import assert from "node:assert/strict";
import { test } from "node:test";
import { redefineAddon } from "@apet97/clockify-addon-sdk/define";
import { createD1Database } from "@apet97/clockify-addon-sdk/stores/d1";
import {
  checkInvariants,
  formatInvariantReport,
  localD1,
  localD1Options,
} from "@apet97/clockify-addon-sdk/testing";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { addon } from "../src/generated/addon.js";
import { tokenCodec } from "../src/generated/codec.js";
import { invariants } from "../workflow/invariants.js";

// --workflow verify runs these invariants itself, from the approved file, so they do not run twice.
const skip = process.env.CLOCKIFY_WORKFLOW_RUNS_INVARIANTS !== undefined;

async function database() {
  const runtime = new Miniflare(convertV4MiniflareOptions(localD1Options));
  return {
    db: createD1Database(localD1(runtime)),
    close: () => runtime.dispose(),
  };
}

for (const [store, options] of [
  [
    "SQLite",
    { addon: redefineAddon(addon, { runtime: "node", store: "sqlite" }) },
  ],
  // The Worker's own database takes about ten times as long, so it gets a few other seeds.
  [
    "D1",
    {
      addon,
      database,
      seed: 101,
      runs: 3,
      defaults: {
        "one big workspace": {
          leaveOut: "tests/worker.test.ts has 300 people in the built Worker.",
        },
      },
    },
  ],
] as const)
  test(
    `the rules hold across seeded runs with faults and removal, on ${store}`,
    { skip },
    async (t) => {
      const secret = crypto.getRandomValues(new Uint8Array(32));
      const report = await checkInvariants({
        env: { codec: tokenCodec(Buffer.from(secret).toString("base64")) },
        ...options,
        ...invariants,
      });
      const text = formatInvariantReport(report);
      t.diagnostic(text);
      assert.ok(report.ok, text);
    },
  );
