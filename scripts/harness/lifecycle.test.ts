import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  createClockifySignatureParser,
  ClockifyAddon,
} from "@apet97/clockify-addon-sdk";
import { handleFetchRequest } from "@apet97/clockify-addon-sdk/adapters/fetch";
import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import { manifest } from "./manifest.ts";
import { openVault } from "./vault.ts";
import { registerLifecycle } from "./lifecycle.ts";

const workspace = "000000000000000000000001";
async function setup(
  t: TestContext,
  workspaceId = workspace,
  developer = true,
  tamper?: "authToken" | "apiUrl",
) {
  const dir = mkdtempSync(join(tmpdir(), "harness-"));
  const vault = await openVault(dir);
  const addon = new ClockifyAddon(manifest("original"));
  const events: string[] = [];
  const clock = emulateAddon({
    manifest: addon.getManifest(),
    developer,
    workspaceId,
    handler: async (request) => {
      if (tamper) {
        const payload = await request.json();
        request = new Request(request.url, {
          method: request.method,
          headers: request.headers,
          body: JSON.stringify({
            ...payload,
            [tamper]:
              tamper === "apiUrl" ? "https://api.clockify.me/api" : "invalid",
          }),
        });
      }
      return handleFetchRequest(addon, request);
    },
  });
  t.after(async () => {
    await clock.close();
    vault.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const parser = createClockifySignatureParser(addon.getManifest().key, {
    publicKey: clock.publicKeyPem,
  });
  registerLifecycle(
    addon,
    vault,
    { parser, expectedWorkspaceId: workspace },
    (kind) => events.push(kind),
  );
  return {
    addon,
    policy: { parser, expectedWorkspaceId: workspace },
    clock,
    events,
    vault,
    load: () => vault.installations.load(workspaceId, clock.addonId),
  };
}

test("only a signed install with a valid developer credential in the pinned workspace can write", async (t) => {
  for (const fixture of [
    await setup(t, "000000000000000000000003"),
    await setup(t, workspace, false),
    await setup(t, workspace, true, "authToken"),
    await setup(t, workspace, true, "apiUrl"),
  ]) {
    assert.equal((await fixture.clock.sendLifecycle("INSTALLED")).status, 401);
    assert.ok(!(await fixture.load()));
    assert.deepEqual(fixture.events, []);
  }
});

test("a verified install stores both tokens and handles settings, status, deletion and a new credential", async (t) => {
  const { clock, load, vault, events } = await setup(t);
  assert.equal((await clock.sendLifecycle("INSTALLED")).status, 204);
  const saved = await load();
  assert.ok(
    saved &&
      saved.authToken === clock.authToken &&
      saved.webhooks?.length === 20,
  );
  // The signed URL of developer.clockify.me has no version. The emulator adds one to its own.
  assert.equal(saved.backendUrl, "https://developer.clockify.me/api");
  const details = { id: "details", name: "Show build details", value: false };
  assert.equal(
    (await clock.sendLifecycle("SETTINGS_UPDATED", { settings: [details] }))
      .status,
    204,
  );
  assert.equal(
    (await vault.settings.load(workspace, clock.addonId))?.values.details,
    false,
  );
  assert.equal(
    (await clock.sendLifecycle("STATUS_CHANGED", { status: "INACTIVE" }))
      .status,
    204,
  );
  assert.equal(await vault.getStatus(workspace, clock.addonId), "INACTIVE");
  assert.equal((await clock.sendLifecycle("DELETED")).status, 204);
  assert.ok(!(await load()));
  assert.ok(!(await vault.settings.load(workspace, clock.addonId)));
  assert.equal((await clock.sendLifecycle("INSTALLED")).status, 204);
  const fresh = await load();
  assert.ok(
    fresh &&
      fresh.authToken !== saved.authToken &&
      fresh.webhooks?.[0].authToken !== saved.webhooks[0].authToken,
  );
  assert.deepEqual(events, [
    "INSTALLED",
    "SETTINGS_UPDATED",
    "STATUS_CHANGED",
    "DELETED",
    "INSTALLED",
  ]);
});

test("a replay preserves installation time and only accepts the declared setting for installed workspaces", async (t) => {
  const { clock, load, events } = await setup(t);
  const setting = { id: "details", name: "details", value: true };
  const status = async () =>
    (await clock.sendLifecycle("STATUS_CHANGED", { status: "ACTIVE" })).status;
  const settings = async (
    items: { id: string; name: string; value: unknown }[],
  ) =>
    (await clock.sendLifecycle("SETTINGS_UPDATED", { settings: items })).status;
  assert.equal(await status(), 401);
  assert.equal(await settings([setting]), 401);
  await clock.sendLifecycle("INSTALLED");
  const time = (await load())!.installedAt;
  await clock.sendLifecycle("INSTALLED");
  assert.equal((await load())!.installedAt, time);
  for (const items of [
    [setting, setting],
    [{ ...setting, id: "other" }],
    [{ ...setting, value: "false" }],
  ])
    assert.equal(await settings(items), 400);
  await clock.sendLifecycle("DELETED");
  assert.equal(await settings([setting]), 401);
  assert.equal(await status(), 401);
  assert.deepEqual(events, ["INSTALLED", "INSTALLED", "DELETED"]);
});

test("two local builds handle signed components and webhooks under one manifest", async (t) => {
  const { clock, addon, policy, vault } = await setup(t);
  const { registerViews } = await import("./views.ts");
  let id: "A" | "B" = "A";
  const observed: string[] = [];
  registerViews(addon, policy, vault, () => ({
    id,
    receive: (kind: string) => observed.push(id + " " + kind),
  }));
  const url = "https://es-addon.wrongendpoint.com";
  const get = async (path: string) =>
    handleFetchRequest(addon, new Request(url + path));
  const original = await (await get("/manifest")).text();
  assert.equal((await clock.sendComponent("/view/sidebar")).status, 401);
  assert.equal((await clock.sendLifecycle("INSTALLED")).status, 204);
  assert.equal((await get("/view/sidebar?build=B")).status, 401);
  assert.equal((await get("/select/B")).status, 404);
  const event = "TIME_ENTRY_UPDATED";
  for (const next of ["A", "B"] as const) {
    id = next;
    const component = await clock.sendComponent("/view/sidebar");
    assert.equal(component.status, 200);
    const body = await component.text();
    assert.ok(
      body.includes("Build " + id) &&
        !body.includes("auth_token") &&
        !body.includes(clock.authToken),
    );
    assert.ok(
      component.headers
        .get("content-security-policy")
        ?.includes("https://developer.clockify.me"),
    );
    assert.equal(
      (await clock.sendWebhook(event, { description: "private-marker" }))
        .status,
      204,
    );
    assert.equal(await (await get("/manifest")).text(), original);
  }
  assert.equal(
    (await clock.sendLifecycle("STATUS_CHANGED", { status: "INACTIVE" }))
      .status,
    204,
  );
  assert.equal((await clock.sendComponent("/view/sidebar")).status, 401);
  assert.equal((await clock.sendWebhook(event, {})).status, 401);
  assert.deepEqual(observed, [
    "A sidebar",
    "A " + event,
    "B sidebar",
    "B " + event,
  ]);
});
