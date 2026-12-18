import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createClockifySignatureParser } from "@apet97/clockify-addon-sdk";
import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import { openVault } from "./vault.ts";
import { listen } from "./server.ts";
import { manifest } from "./manifest.ts";
import { observation } from "./observation.ts";

const empty = [
  "installation-declined",
  "developer-signature-rejected",
  "sign-in-required",
];
const missing = "no-signed-component";
const allowed = (capture: ReturnType<typeof observation>) =>
  [...empty, missing].filter((reason) => capture.blocker(reason));

test("a signed request after restart cannot be reported as a failed install", async (t) => {
  const workspaceId = "000000000000000000000001";
  const dir = mkdtempSync(join(tmpdir(), "observe-"));
  const m = manifest("original");
  let port = 0,
    tamper = false;
  const clock = emulateAddon({
    manifest: m,
    workspaceId,
    developer: true,
    handler: async (request) => {
      const u = new URL(request.url);
      if (tamper) request.headers.set("x-addon-lifecycle-token", "wrong");
      return fetch("http://127.0.0.1:" + port + u.pathname + u.search, request);
    },
  });
  const policy = {
    expectedWorkspaceId: workspaceId,
    parser: createClockifySignatureParser(m.key, {
      publicKey: clock.publicKeyPem,
    }),
  };
  const session = async () => {
    const vault = await openVault(dir);
    const capture = observation(vault);
    const server = await listen(vault, policy, capture.record, 0);
    port = server.port;
    return {
      capture,
      close: async () => {
        await server.close();
        vault.close();
      },
    };
  };
  let live = await session();
  t.after(async () => {
    await live.close();
    await clock.close();
    rmSync(dir, { recursive: true, force: true });
  });
  assert.deepEqual(allowed(live.capture), empty);
  tamper = true;
  assert.equal((await clock.sendLifecycle("INSTALLED")).status, 401);
  assert.deepEqual(allowed(live.capture), empty);
  tamper = false;
  assert.equal((await clock.sendLifecycle("INSTALLED")).status, 204);
  assert.deepEqual(allowed(live.capture), [missing]);
  assert.equal((await clock.sendComponent("/view/sidebar")).status, 200);
  assert.deepEqual(allowed(live.capture), []);
  await live.close();
  live = await session();
  assert.deepEqual(
    allowed(live.capture),
    [],
    "startup with saved installation",
  );
  assert.equal((await clock.sendComponent("/view/sidebar")).status, 200);
  assert.deepEqual(allowed(live.capture), [], "signed component after restart");
  assert.equal((await clock.sendWebhook("TIME_ENTRY_UPDATED", {})).status, 204);
  assert.deepEqual(allowed(live.capture), []);
  assert.equal((await clock.sendLifecycle("DELETED")).status, 204);
  await live.close();
  live = await session();
  assert.deepEqual(allowed(live.capture), empty);
  assert.equal((await clock.sendLifecycle("DELETED")).status, 204);
  assert.deepEqual(
    allowed(live.capture),
    [],
    "verified deletion without installation",
  );
});

test("a second identity cannot inherit a component or a missing-component blocker", () => {
  for (const first of [true, false]) {
    const capture = observation({ stored: false });
    const component = { kind: "component", addonId: "x", build: "A" } as const;
    capture.record({ ...component, kind: "INSTALLED" });
    if (first) capture.record(component);
    capture.record({ ...component, kind: "INSTALLED", addonId: "y" });
    assert.deepEqual(allowed(capture), []);
    capture.record(component);
    assert.equal(capture.complete, false);
    assert.deepEqual(allowed(capture), []);
  }
});

test("an incomplete or oversized observation can produce neither kind of receipt", () => {
  const capture = observation({ stored: false });
  const event = { kind: "INSTALLED", addonId: "x", build: "A" } as const;
  assert.equal(capture.mayVerify, false);
  capture.record(event);
  assert.equal(capture.mayVerify, false);
  capture.record({ ...event, kind: "component" });
  assert.equal(capture.mayVerify, true);
  const stream: number[] = [];
  for (let i = 0; i < 1024; i++) capture.append(stream, i);
  assert.equal(capture.mayVerify, true);
  assert.equal(stream.length, 1024);
  capture.append(stream, 1024);
  assert.equal(stream.length, 1024);
  assert.equal(capture.mayVerify, false);
  assert.deepEqual(allowed(capture), []);
  const restarted = observation({ stored: true });
  assert.equal(restarted.mayVerify, false);
  restarted.record(event);
  restarted.record({ ...event, kind: "component" });
  assert.equal(restarted.mayVerify, true);
  restarted.record({ ...event, addonId: "y" });
  assert.equal(restarted.mayVerify, false);
});
