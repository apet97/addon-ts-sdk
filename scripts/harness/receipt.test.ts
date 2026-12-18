import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import test from "node:test";
import { CLOCKIFY_PLATFORM_PUBLIC_KEY_SHA256 } from "@apet97/clockify-addon-sdk";
import { manifest } from "./manifest.ts";
import { receiptStatus } from "./receipt.ts";

const time = 1700000000000;
const hash = (revision: "original" | "revision") =>
  createHash("sha256")
    .update(JSON.stringify(manifest(revision)))
    .digest("hex");
const pin = {
  mode: "live",
  workspaceMatch: true,
  workspaceSha256:
    "5c6c23d8e43014286aa8df936a528671be1a5be92e5315a51a752bf432f7a4a1",
  platformKeySha256: CLOCKIFY_PLATFORM_PUBLIC_KEY_SHA256,
};
const base = hash("original"),
  variant = hash("revision");
const control = {
  ...pin,
  status: "verified",
  signedInstall: true,
  encryptedReadback: true,
  signedComponent: true,
  installedHash: base,
  startedAt: time,
  completedAt: time + 110000,
  fetches: [{ at: time + 1000, hash: base }],
  lifecycle: [{ at: time + 2000, type: "INSTALLED" }],
  components: [{ at: time + 6000, build: "A" }],
  counts: { lifecycle: 1, components: 1, webhooks: 0 },
  observation: {
    oldLabel: "Platform checks",
    newLabel: "Platform checks B",
    revisionHash: variant,
    initialLabelVisibleAt: time + 8000,
    start: time + 10000,
    reload: time + 12000,
    checkedAt: time + 90000,
    end: time + 100000,
    newLabelVisible: false,
    manualAction: "reload",
    credentialChanged: false,
    restoredHash: base,
    restoredAt: time + 101000,
  },
};

test("receipt acceptance needs the pinned installation, signed component, timed UI observation and restoration", () => {
  const code = (data: unknown) => receiptStatus(JSON.stringify(data));
  assert.equal(code(control), 0);
  const blocked = {
    ...pin,
    status: "blocked",
    reason: "sign-in-required",
    at: time,
  };
  assert.equal(code(blocked), 2);
  assert.equal(code({ ...blocked, reason: "other" }), 1);
  for (const patch of [
    { mode: "simulated" },
    { platformKeySha256: "0".repeat(64) },
    { workspaceMatch: false },
    { workspaceSha256: "0".repeat(64) },
    { signedComponent: undefined },
    { signedInstall: false },
    { encryptedReadback: false },
    { installedHash: variant },
    { fetches: [] },
    { fetches: [{ at: time + 4000, hash: base }] },
    { components: [] },
    { lifecycle: [] },
    { captures: ["unsafe-file"] },
    { extra: "auth_token=marker" },
    { extra: "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ4In0.fixture" },
    { counts: { ...control.counts, lifecycle: 2 } },
  ])
    assert.equal(code({ ...control, ...patch }), 1);
  for (const patch of [
    { start: time + 60000 },
    { end: time + 50000 },
    { checkedAt: time + 10000 },
    { reload: undefined },
    { revisionHash: base },
    { newLabel: "unmatched" },
    { restoredHash: variant },
    { credentialChanged: undefined },
  ]) {
    assert.equal(
      code({ ...control, observation: { ...control.observation, ...patch } }),
      1,
    );
  }
  assert.equal(receiptStatus("broken"), 1);
});
