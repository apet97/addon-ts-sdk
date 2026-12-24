import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import { expect, it, onTestFinished, vi } from "vitest";
import { action, component, defineAddon, json, webhook } from "../src/define";
import { formatAddonError } from "../src/clockify/clockify-observability";
import type { AddonErrorContext } from "../src/shared/addon";
import { generateTestKeys, signTestToken } from "../src/testing";

const HOUR = 3_600_000;
const parentOrigin = "https://app.clockify.me";
const baseUrl = "https://refused.example";
const addon = defineAddon({
  key: "refused",
  name: "Refused",
  baseUrl,
  store: "memory",
  components: {
    home: component.sidebar({ label: "Home", handler: () => json({ ok: true }) }),
    team: component.reportsTab({
      label: "Team",
      accessLevel: "ADMINS",
      handler: () => json({ ok: true }),
      actions: { save: action({ handler: () => json({ ok: true }) }) },
    }),
  },
  webhooks: { deleted: webhook({ events: ["TAG_DELETED"], handler: () => undefined }) },
});

async function start(options: { publicKey?: string; role?: "member" } = {}) {
  const clock = { now: Date.now() };
  const lines: string[] = [];
  const emulator = emulateAddon({
    manifest: (await addon.compile()).manifest,
    role: options.role,
    handler: (request) => app.fetchHandler(request),
  });
  const app = await addon.instantiate({
    parentOrigin,
    publicKey: options.publicKey ?? emulator.publicKeyPem,
    fetch: emulator.fetch,
    now: () => clock.now,
    onError: (error: unknown, context: AddonErrorContext) =>
      lines.push(formatAddonError(error, context)),
  });
  onTestFinished(async () => {
    await app.shutdown();
    await emulator.close();
  });
  const page = async (token: string) =>
    (await app.fetchHandler(new Request(`${baseUrl}/components/home?auth_token=${token}`))).status;
  return { app, clock, emulator, lines, page };
}

const tag = { id: "64a687e29ae1f428e7ebe312", name: "Tag" };
const WRONG_SIGNATURE =
  "[clockify-addon] router: A request was refused: the signature of its token does not match the public key. If Clockify sent it, check the publicKey that you give the add-on. Without one, update the SDK, which has Clockify's key.";

it("says once an hour that the signatures do not match the public key", async () => {
  const other = await generateTestKeys();
  const { clock, emulator, lines } = await start({ publicKey: other.pem });
  const statuses = async () => [
    (await emulator.sendLifecycle("INSTALLED")).status,
    (await emulator.sendComponent("/components/home")).status,
    (await emulator.sendWebhook("TAG_DELETED", tag)).status,
  ];
  expect(await statuses()).toEqual([401, 401, 401]);
  expect(lines).toEqual([WRONG_SIGNATURE]);
  clock.now += HOUR - 1;
  await statuses();
  expect(lines).toHaveLength(1);
  clock.now += 1;
  await statuses();
  expect(lines).toEqual([WRONG_SIGNATURE, WRONG_SIGNATURE]);
});

it("says that a token is for another add-on key, and not that one is too old or no token", async () => {
  const keys = await generateTestKeys();
  const { lines, page } = await start({ publicKey: keys.pem });
  const claims = { type: "addon", workspaceId: "w", addonId: "a", user: "u" };
  const sign = (key: string, expiresIn?: string) =>
    signTestToken(keys.privateKey, key, claims, expiresIn);
  expect(await page(await sign("refused", "1 minute ago"))).toBe(401);
  expect(await page("abc")).toBe(401);
  expect(await page("")).toBe(401);
  expect(lines).toEqual([]);
  expect(await page(await sign("other"))).toBe(401);
  expect(lines).toEqual([
    "[clockify-addon] router: A request was refused: its token is for another add-on key. The key in the manifest must be the one under which the add-on is registered.",
  ]);
});

it("says that the public key cannot be read", async () => {
  const { emulator, lines } = await start({ publicKey: "no key" });
  expect((await emulator.sendComponent("/components/home")).status).toBe(401);
  expect(lines).toEqual([
    expect.stringContaining("the add-on could not check its token. Look at the publicKey"),
  ]);
});

it("reports a webhook whose token is not the stored one", async () => {
  const { app, emulator, lines } = await start();
  await emulator.sendLifecycle("INSTALLED");
  const { workspaceId, addonId } = emulator;
  const saved = await app.stores.installations.load(workspaceId, addonId);
  await app.stores.installations.save({
    ...saved!,
    webhooks: saved!.webhooks!.map((item) => ({ ...item, authToken: "older" })),
  });
  expect((await emulator.sendWebhook("TAG_DELETED", tag)).status).toBe(401);
  expect(lines).toEqual([
    `[clockify-addon] router in workspace ${workspaceId} POST /webhooks/tag-deleted: A signed webhook was refused: its token is not the stored one. The next INSTALLED of the workspace stores the current tokens.`,
  ]);
});

it("lets nobody without a token from Clockify fill the log through a webhook address", async () => {
  const { app, emulator, lines } = await start();
  await emulator.sendLifecycle("INSTALLED");
  const { workspaceId, addonId } = emulator;
  const other = await generateTestKeys();
  const claims = { type: "addon", workspaceId, addonId };
  const foreign = await signTestToken(other.privateKey, "refused", claims);
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const unsigned = `${part({ alg: "none" })}.${part({ iss: "clockify", sub: "refused", ...claims })}.`;
  // A person who opened a page has this one. Clockify signed it, and not for a webhook.
  const seen = vi.spyOn(app, "fetchHandler");
  await emulator.sendComponent("/components/home");
  const page = new URL(seen.mock.calls[0]![0].url).searchParams.get("auth_token")!;
  seen.mockRestore();
  const send = async (token?: string) =>
    (
      await app.fetchHandler(
        new Request(`${baseUrl}/webhooks/tag-deleted`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "clockify-webhook-event-type": "TAG_DELETED",
            ...(token !== undefined && { "clockify-signature": token }),
          },
          body: JSON.stringify(tag),
        }),
      )
    ).status;
  for (let round = 0; round < 25; round++)
    for (const token of [undefined, "", "abc", "a.b.c", foreign, unsigned, page])
      expect(await send(token)).toBe(401);
  expect(lines).toEqual([WRONG_SIGNATURE]);
});

it("tells the page script why a button is refused", async () => {
  const { emulator } = await start();
  await emulator.sendLifecycle("INSTALLED");
  await emulator.sendLifecycle("STATUS_CHANGED", { status: "INACTIVE" });
  const inactive = {
    error: "The add-on is not active in this workspace. Ask a workspace admin.",
  };
  for (const reply of [
    await emulator.sendFromComponent("/actions/save", { method: "POST" }),
    await emulator.sendFromComponent("/components/home"),
  ])
    expect([reply.status, await reply.json()]).toEqual([403, inactive]);

  const member = await start({ role: "member" });
  await member.emulator.sendLifecycle("INSTALLED");
  const refused = await member.emulator.sendFromComponent("/actions/save", { method: "POST" });
  expect([refused.status, await refused.json()]).toEqual([
    403,
    { error: "Only an owner or admin of the workspace can use this." },
  ]);
  const foreign = await member.app.fetchHandler(
    new Request(`${baseUrl}/actions/save`, {
      method: "POST",
      headers: { origin: "https://other.example", "x-addon-token": "abc" },
    }),
  );
  expect([foreign.status, await foreign.text()]).toEqual([403, ""]);
});
