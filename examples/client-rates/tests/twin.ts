import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import {
  openTwin,
  type OpenTwinOptions,
} from "@apet97/clockify-addon-sdk/testing";
import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import { addon } from "../src/generated/addon.js";
import { tokenCodec } from "../src/generated/codec.js";
import { createSqliteDatabase } from "@apet97/clockify-addon-sdk/stores/sqlite";

type Emulator = ReturnType<typeof emulateAddon>;
/** The options of emulateAddon, such as role, now, timeZone, seed or decisions, and two of openTwin. */
export type TwinOptions = Partial<
  Omit<Parameters<typeof emulateAddon>[0], "manifest" | "handler">
> &
  Pick<OpenTwinOptions<Emulator>, "transport" | "env">;

async function database() {
  const db = createSqliteDatabase(":memory:");
  return { db, close: () => db.close() };
}

/**
 * Start the add-on in this process against the local Clockify emulator (one workspace with seeded
 * users, projects, clients, tags and entries) and install it. The emulator signs every token, so
 * no Clockify account or API key is needed.
 *
 * ctx.now() is the emulator's clock. It starts at the option now, and a pause of the add-on moves it
 * without waiting. transport stands between the add-on and Clockify, to count or change a request.
 * Each answer of Clockify has a Date header with the time of that clock, which the emulator itself does not send.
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
  const clock: { now?: () => number } = {};
  const twin = await openTwin({
    addon,
    emulate: emulateAddon,
    emulator,
    transport: (request, next) => {
      const dated = async (sent: Request) => {
        const answer = await next(sent);
        if (clock.now)
          answer.headers.set("date", new Date(clock.now()).toUTCString());
        return answer;
      };
      return transport ? transport(request, dated) : dated(request);
    },
    env: { codec: tokenCodec(secret), ...env },
    database,
  });
  clock.now = () => twin.now();
  t.after(async () => {
    await twin.close();
    assert.deepEqual(twin.updates.lost, []);
  });
  return twin;
}
