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
  badCredential = false,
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
      if (badCredential) {
        const payload = await request.json();
        request = new Request(request.url, {
          method: request.method,
          headers: request.headers,
          body: JSON.stringify({ ...payload, authToken: "invalid" }),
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
    await setup(t, workspace, true, true),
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
  assert.equal(saved.backendUrl, clock.backendUrl);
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
