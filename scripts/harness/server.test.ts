import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createClockifySignatureParser } from "@apet97/clockify-addon-sdk";
import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import { manifest } from "./manifest.ts";
import { openVault } from "./vault.ts";
import { original, revision, sha256 } from "./receipt.ts";
import { listen } from "./server.ts";

test("loopback serves two known revisions, only dispatches signed active requests, and logs no input", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "harness-"));
  const vault = await openVault(dir);
  let port = 0;
  let tamper = "";
  const m = manifest("original");
  const workspaceId = "000000000000000000000001";
  const clock = emulateAddon({
    manifest: m,
    developer: true,
    workspaceId,
    handler: async (request) => {
      const url = new URL(request.url);
      if (tamper) request.headers.set(tamper, "wrong");
      return fetch(
        "http://127.0.0.1:" + port + url.pathname + url.search,
        request,
      );
    },
  });
  const events: unknown[] = [];
  const instance = await listen(
    vault,
    {
      expectedWorkspaceId: workspaceId,
      parser: createClockifySignatureParser(m.key, {
        publicKey: clock.publicKeyPem,
      }),
    },
    (event) => events.push(event),
    0,
  );
  t.after(async () => {
    await instance.close();
    await clock.close();
    vault.close();
    rmSync(dir, { recursive: true, force: true });
  });
  port = instance.port;
  const get = (path: string) => fetch("http://127.0.0.1:" + port + path);
  for (const path of [
    "/.local/key",
    "/key",
    "/installations.sqlite",
    "/admin",
    "/select/B",
  ])
    assert.equal((await get(path)).status, 404);
  for (const [name, hash] of [
    ["original", original],
    ["revision", revision],
    ["original", original],
  ] as const) {
    instance.selection.revision = name;
    const response = await get("/manifest?revision=other");
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(sha256(await response.text()), hash);
    const slash = await get("/manifest/");
    assert.equal((await get("/manifest//")).status, 404);
    for (const path of ["/manifest", "/manifest/"]) {
      const head = await fetch("http://127.0.0.1:" + port + path, {
        method: "HEAD",
      });
      assert.equal(head.status, 200);
      assert.match(
        head.headers.get("content-type") ?? "",
        /^application\/json(?:;|$)/,
      );
      assert.equal(head.headers.get("cache-control"), "no-store");
      assert.equal(await head.text(), "");
    }
    assert.equal(sha256(await slash.text()), hash);
    assert.equal(slash.headers.get("cache-control"), "no-store");
  }
  const expected = [
    "GET /manifest",
    "GET /icon.svg",
    ...m.components.map((c) => "GET " + c.path),
    ...[...m.lifecycle, ...m.webhooks].map((c) => "POST " + c.path),
  ];
  assert.deepEqual(
    instance.routes.map((r) => r.method + " " + r.path).sort(),
    expected.sort(),
  );
  const deliver = () =>
    clock.sendWebhook("TIME_ENTRY_UPDATED", { description: "marker-content" });
  assert.equal((await deliver()).status, 401);
  assert.equal((await clock.sendLifecycle("INSTALLED")).status, 204);
  const count = events.length;
  for (const header of ["clockify-signature", "clockify-webhook-event-type"]) {
    tamper = header;
    assert.equal((await deliver()).status, 401);
  }
  assert.equal(events.length, count);
  tamper = "";
  assert.equal((await deliver()).status, 204);
  instance.selection.build = "B";
  assert.equal(
    (
      await clock.sendLifecycle("SETTINGS_UPDATED", {
        settings: [{ id: "details", name: "Details", value: false }],
      })
    ).status,
    204,
  );
  const component = await clock.sendComponent("/view/sidebar");
  assert.equal(component.status, 200);
  assert.ok(!(await component.text()).includes("Build "));
  assert.equal((await clock.sendLifecycle("DELETED")).status, 204);
  assert.equal((await deliver()).status, 401);
  assert.equal((await clock.sendComponent("/view/sidebar")).status, 401);
  const evidence = JSON.stringify(events);
  assert.ok(
    !evidence.includes(clock.authToken) &&
      !/(marker-content|auth_token|eyJ)/i.test(evidence),
  );
  assert.deepEqual(
    events.slice(0, 12),
    [original, revision, original].flatMap((hash) =>
      ["GET", "GET", "HEAD", "HEAD"].map((method) => ({
        kind: "manifest",
        hash,
        method,
      })),
    ),
  );
  assert.deepEqual(
    events.slice(12).map((event) => (event as { kind: string }).kind),
    ["INSTALLED", "webhook", "SETTINGS_UPDATED", "component", "DELETED"],
  );
});
