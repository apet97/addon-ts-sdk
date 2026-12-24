import { randomBytes } from "node:crypto";
import { emulateAddon, type AddonEmulator } from "@apet97/clockify115-testkit/addon";
import { expect, it, onTestFinished } from "vitest";
import {
  createClockifyAesGcmTokenCodec,
  createRotatingClockifyTokenCodec,
  wrapClockifyInstallationStoreWithEncryption,
  type ClockifyTokenCodec,
} from "../src/clockify/clockify-installation-store";
import { action, defineAddon, type AddonInstance } from "../src/define";
import { serve } from "../src/runtime/node";
import { worker } from "../src/runtime/worker";
import { createClockifyStores } from "../src/stores/schema";
import { sql, type SqlDatabase } from "../src/stores/sql";
import { createSqliteDatabase } from "../src/stores/sqlite";
import { countedD1 } from "./counted-d1";

const newKey = () => randomBytes(32).toString("base64");
const codecOf = async (key: string) =>
  createClockifyAesGcmTokenCodec(
    await crypto.subtle.importKey("raw", Buffer.from(key, "base64"), "AES-GCM", false, [
      "encrypt",
      "decrypt",
    ]),
  );
const DONE = /Each stored token and secret has the new key now/;

/** An installed add-on with one secret. `read` answers what a page of it gets with the variables of that start. */
async function bench(runtime: "node" | "worker") {
  const addon = defineAddon({
    key: "rotation",
    name: "Rotation",
    baseUrl: "https://rotation.example",
    store: runtime === "node" ? "sqlite" : "d1",
    webhooks: { entry: { events: ["NEW_TAG"], handler: () => undefined } },
    actions: {
      save: action({
        handler: async ({ secrets }) => {
          await secrets.put("signing", "the secret");
          return { ok: true };
        },
      }),
      read: action({
        uses: ["users.getCurrentUser"],
        handler: async ({ secrets, clockify }) => ({
          secret: await secrets.get("signing"),
          user: (await clockify.users.getCurrentUser()).id,
        }),
      }),
    },
  } as never);
  const { manifest } = await addon.compile();
  let handler: (request: Request) => Promise<Response>;
  const clock: AddonEmulator = emulateAddon({ manifest, handler: (request) => handler(request) });
  onTestFinished(() => clock.close());
  const errors: string[] = [];
  const options = {
    publicKey: clock.publicKeyPem,
    fetch: clock.fetch,
    onError: (error: unknown) => errors.push(String(error)),
  };
  const local = createSqliteDatabase(":memory:");
  onTestFinished(() => local.close());
  const d1 = runtime === "worker" ? countedD1() : undefined;
  let db: SqlDatabase = local;
  async function start(keys: Readonly<Record<string, string>>, codec?: ClockifyTokenCodec) {
    errors.length = 0;
    const env = { CLOCKIFY_PARENT_ORIGIN: "https://app.clockify.me", ...keys };
    const own = { ...options, codec: codec ?? (await codecOf(keys.ADDON_KEY!)) };
    if (d1) {
      const app = worker(addon, { ...own, db: d1.db });
      handler = (request) => app.fetch(request, env);
      expect((await handler(new Request("https://rotation.example/manifest"))).status).toBe(200);
      return;
    }
    const { addon: app } = await serve(addon, { ...own, db, env, listener: false });
    handler = (request) => (app as AddonInstance).fetchHandler(request);
  }
  const act = async (name: string) => {
    const answer = await clock.sendFromComponent(`/actions/${name}`, { method: "POST", body: {} });
    return answer.status === 200 ? answer.json() : answer.status;
  };
  return {
    clock,
    errors,
    start,
    act,
    use: (next: SqlDatabase) => (db = next),
    get db() {
      return db;
    },
  };
}
const good = { secret: "the secret", user: expect.any(String) };

it.each(["node", "worker"] as const)(
  "%s: ADDON_KEY_NEW saves every stored token and secret with the new key, so the old one can go",
  async (runtime) => {
    const run = await bench(runtime);
    const [old, next] = [newKey(), newKey()];
    await run.start({ ADDON_KEY: old });
    expect((await run.clock.sendLifecycle("INSTALLED")).ok).toBe(true);
    await run.act("save");
    expect(await run.act("read")).toEqual(good);

    await run.start({ ADDON_KEY: old, ADDON_KEY_NEW: next });
    expect(run.errors).toEqual([expect.stringMatching(DONE)]);
    expect(await run.act("read")).toEqual(good);

    await run.start({ ADDON_KEY: next });
    expect(await run.act("read")).toEqual(good);
    expect(run.errors).toEqual([]);

    // The old key opens nothing any more.
    await run.start({ ADDON_KEY: old });
    expect(await run.act("read")).not.toEqual(good);
  },
);

it("takes a key with a line break behind it, as a file or a secret store gives it, in both variables", async () => {
  const run = await bench("node");
  // The codec that the creator writes into each add-on.
  const file = new URL("../../examples/short-entries/src/generated/codec.ts", import.meta.url);
  const { tokenCodec } = (await import(file.href)) as {
    tokenCodec: (secret: unknown) => ClockifyTokenCodec;
  };
  const start = (keys: Readonly<Record<string, string>>) =>
    run.start(keys, tokenCodec(keys.ADDON_KEY));
  const [old, next] = [`${newKey()}\n`, ` ${newKey()}\r\n`];
  await start({ ADDON_KEY: old });
  await run.clock.sendLifecycle("INSTALLED");
  await run.act("save");
  await start({ ADDON_KEY: old, ADDON_KEY_NEW: next });
  expect(run.errors).toEqual([expect.stringMatching(DONE)]);
  // The operator does what the message says.
  await start({ ADDON_KEY: next });
  expect(await run.act("read")).toEqual(good);
  for (const wrong of ["", "\n", "c2hvcnQ=\n", undefined])
    expect(() => tokenCodec(wrong)).toThrow("Set ADDON_KEY to 32 random bytes in base64");
});

it("does the same for a codec of your own, changes no row twice, and names what neither key opens", async () => {
  const run = await bench("node");
  const [first, second, other] = await Promise.all([newKey(), newKey(), newKey()].map(codecOf));
  await run.start({}, first);
  await run.clock.sendLifecycle("INSTALLED");
  await run.act("save");
  const rows = () =>
    Promise.all(
      ["clockify_installations", "clockify_addon_data"].map((table) =>
        run.db.run(sql(`SELECT * FROM ${table}`)),
      ),
    );
  const before = await rows();
  await run.start({}, createRotatingClockifyTokenCodec(second!, first!));
  const after = await rows();
  expect(after).not.toEqual(before);
  // Only the encrypted texts differ: the installation, its generation and the revision of the secret stay.
  const without = (found: typeof before) =>
    found.map((table) =>
      table.map((row) => ({ ...row, auth_token: "", webhooks_json: "", value_json: "" })),
    );
  expect(without(after)).toEqual(without(before));
  await run.start({}, createRotatingClockifyTokenCodec(second!, first!));
  expect(await rows()).toEqual(after);

  await run.start({}, createRotatingClockifyTokenCodec(other!, first!));
  expect(await rows()).toEqual(after);
  expect(run.errors.join()).toContain(`workspace ${run.clock.workspaceId}`);
  expect(run.errors.join()).not.toMatch(DONE);
});

it("changes every installation, also when they do not fit in one page of the database", async () => {
  const run = await bench("node");
  const [first, second] = await Promise.all([newKey(), newKey()].map(codecOf));
  await run.start({}, first);
  await run.clock.sendLifecycle("INSTALLED");
  const opened = (codec: ClockifyTokenCodec) =>
    wrapClockifyInstallationStoreWithEncryption(createClockifyStores(run.db).installations, codec);
  const { workspaceId, addonId } = run.clock;
  const installed = (await opened(first!).load(workspaceId, addonId))!;
  const others = Array.from({ length: 150 }, (_, index) => `other-${index}`);
  for (const other of others)
    await opened(first!).save({ ...installed, workspaceId: other, authToken: `token-${other}` });

  await run.start({}, createRotatingClockifyTokenCodec(second!, first!));
  expect(run.errors).toEqual([expect.stringMatching(DONE)]);
  const tokens = await Promise.all(
    [workspaceId, ...others].map(
      async (id) => (await opened(second!).load(id, addonId))?.authToken,
    ),
  );
  expect(tokens).toEqual([installed.authToken, ...others.map((other) => `token-${other}`)]);
});

it.each([
  ["an installation that Clockify removes", "DELETE FROM clockify_installations", []],
  [
    "a token that Clockify renews",
    "UPDATE clockify_installations SET auth_token = 'renewed', webhooks_json = 'renewed'",
    [{ auth_token: "renewed", webhooks_json: "renewed" }],
  ],
])("leaves %s meanwhile", async (_, meanwhile, left) => {
  const run = await bench("node");
  const [first, second] = await Promise.all([newKey(), newKey()].map(codecOf));
  await run.start({}, first);
  await run.clock.sendLifecycle("INSTALLED");
  const real = run.db;
  run.use({
    ...real,
    run: (statement) => real.run(statement),
    atomic: async (statements) => {
      if (statements.some((item) => item.sql.startsWith("UPDATE clockify_installations SET auth")))
        await real.run(sql(meanwhile));
      return real.atomic(statements);
    },
  });
  await run.start({}, createRotatingClockifyTokenCodec(second!, first!));
  expect(
    await real.run(sql("SELECT auth_token, webhooks_json FROM clockify_installations")),
  ).toEqual(left);
});

it("leaves a secret that the add-on saves meanwhile", async () => {
  const run = await bench("node");
  const [first, second] = await Promise.all([newKey(), newKey()].map(codecOf));
  await run.start({}, first);
  await run.clock.sendLifecycle("INSTALLED");
  await run.act("save");
  const real = run.db;
  run.use({
    ...real,
    run: (statement) => real.run(statement),
    atomic: async (statements) => {
      if (statements.some((item) => item.sql.startsWith("UPDATE clockify_addon_data SET value")))
        await real.run(sql("UPDATE clockify_addon_data SET value_json = 'saved'"));
      return real.atomic(statements);
    },
  });
  await run.start({}, createRotatingClockifyTokenCodec(second!, first!));
  expect(await real.run(sql("SELECT value_json FROM clockify_addon_data"))).toEqual([
    { value_json: "saved" },
  ]);
});

it("refuses a new key of the wrong length", async () => {
  const run = await bench("node");
  await expect(run.start({ ADDON_KEY: newKey(), ADDON_KEY_NEW: "c2hvcnQ=" })).rejects.toThrow(
    "ADDON_KEY_NEW must be 32 random bytes in base64.",
  );
});
