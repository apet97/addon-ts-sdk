import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import {
  openTwin,
  type OpenTwinOptions,
} from "@apet97/clockify-addon-sdk/testing";
import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import { addon } from "../src/generated/addon.js";
import { tokenCodec } from "../src/generated/codec.js";
import { Pool } from "pg";
import { createPostgresDatabase } from "@apet97/clockify-addon-sdk/stores/postgres";

type Emulator = ReturnType<typeof emulateAddon>;
/** The options of emulateAddon, such as role, now, timeZone, seed or decisions, and two of openTwin. */
export type TwinOptions = Partial<
  Omit<Parameters<typeof emulateAddon>[0], "manifest" | "handler">
> &
  Pick<OpenTwinOptions<Emulator>, "transport" | "env">;

/** Each test gets its own schema in the test database, dropped again afterwards. */
async function database() {
  const connectionString = process.env.CLOCKIFY_TEST_POSTGRES_URL;
  if (!connectionString)
    throw new Error("Set CLOCKIFY_TEST_POSTGRES_URL to a test database.");
  const pool = new Pool({ connectionString, connectionTimeoutMillis: 5000 });
  const schema = "addon_" + crypto.randomUUID().replaceAll("-", "");
  await pool.query("CREATE SCHEMA " + schema);
  return {
    db: createPostgresDatabase(pool, { schema }),
    async close() {
      await pool.query("DROP SCHEMA " + schema + " CASCADE");
      await pool.end();
    },
  };
}

/**
 * Start the add-on in this process against the local Clockify emulator (one workspace with seeded
 * users, projects, clients, tags and entries) and install it. The emulator signs every token, so
 * no Clockify account or API key is needed.
 *
 * ctx.now() is the emulator's clock. It starts at the option now, and a pause of the add-on moves it
 * without waiting. transport stands between the add-on and Clockify, to count or change a request.
 *
 * The test fails when an update of the add-on reset a field that its body did not name.
 */
export async function startTwin(
  t: TestContext,
  { transport, env, ...emulator }: TwinOptions = {},
) {
  const secret = Buffer.from(
    crypto.getRandomValues(new Uint8Array(32)),
  ).toString("base64");
  const twin = await openTwin({
    addon,
    emulate: emulateAddon,
    emulator,
    transport,
    env: { codec: tokenCodec(secret), ...env },
    database,
  });
  t.after(async () => {
    await twin.close();
    assert.deepEqual(twin.updates.lost, []);
  });
  return twin;
}
