import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createPostgresDatabase } from "@apet97/clockify-addon-sdk/stores/postgres";
import {
  checkInvariants,
  formatInvariantReport,
} from "@apet97/clockify-addon-sdk/testing";
import { Pool } from "pg";
import { addon } from "../src/generated/addon.js";
import { tokenCodec } from "../src/generated/codec.js";
import { auditInvariants } from "./invariants.js";

const secret = Buffer.from(crypto.getRandomValues(new Uint8Array(32)));
const connectionString = process.env.CLOCKIFY_TEST_POSTGRES_URL;
assert.ok(
  connectionString,
  "Set CLOCKIFY_TEST_POSTGRES_URL to a test database.",
);
const pool = new Pool({ connectionString });
after(() => pool.end());

/** A schema of its own for each run. */
async function database() {
  const schema = "audit_" + crypto.randomUUID().replaceAll("-", "");
  await pool.query("CREATE SCHEMA " + schema);
  return {
    db: createPostgresDatabase(pool, { schema }),
    close: () => pool.query("DROP SCHEMA " + schema + " CASCADE"),
  };
}

test("the audit names the entries without a required field in every world", async () => {
  const report = await checkInvariants({
    addon,
    env: { codec: tokenCodec(secret.toString("base64")) },
    database,
    ...auditInvariants,
  });
  assert.ok(report.ok, formatInvariantReport(report));
});
