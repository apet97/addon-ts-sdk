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
  webhooks: [],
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
    workspaceMatch: null,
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

test("observations and counts require corresponding events and an unambiguous record", () => {
  const code = (data: unknown) => receiptStatus(JSON.stringify(data));
  const at = time + 50000;
  const displayed = {
    ...control,
    observation: { ...control.observation, newLabelVisible: true },
  };
  assert.equal(code(displayed), 1);
  assert.equal(
    code({
      ...displayed,
      fetches: [...control.fetches, { at, hash: variant }],
    }),
    0,
  );
  assert.equal(
    code({ ...control, counts: { ...control.counts, webhooks: 1 } }),
    1,
  );
  for (const type of ["DELETED", "INSTALLED"]) {
    assert.equal(
      code({
        ...control,
        lifecycle: [...control.lifecycle, { at, type }],
        counts: { ...control.counts, lifecycle: 2 },
      }),
      1,
    );
  }
  assert.equal(
    code({ ...control, fetches: [{ at, hash: variant }, ...control.fetches] }),
    1,
  );
  assert.equal(
    code({
      ...control,
      fetches: [...control.fetches, { at: time + 103000, hash: variant }],
    }),
    1,
  );
  assert.equal(
    code({
      ...pin,
      status: "blocked",
      at,
      reason: "sign-in-required",
      workspaceMatch: null,
      platformKeySha256: "test",
    }),
    1,
  );
  assert.equal(
    receiptStatus('{"mode":"shadow",' + JSON.stringify(control).slice(1)),
    1,
  );
  assert.equal(
    base,
    "07cff362b3195d72198a36493ad29441bc4bbb1f8c10bd2a28a17767ee39a952",
  );
  assert.equal(
    variant,
    "6fd8d2bfbdd6bdbc98e1af4d4c8b5e9a1fe932ee34c90686bcbb8d103a9b0eba",
  );
});

test("credential changes need corresponding events and blocked evidence leaves workspace verification unknown", () => {
  const check = (data: unknown) => receiptStatus(JSON.stringify(data));
  const changed = {
    ...control,
    observation: { ...control.observation, credentialChanged: true },
  };
  assert.equal(check(changed), 1);
  assert.equal(
    check({
      ...changed,
      counts: { ...control.counts, lifecycle: 2 },
      lifecycle: [
        ...control.lifecycle,
        { at: time + 50000, type: "INSTALLED" },
      ],
    }),
    0,
  );
  assert.equal(
    check({ ...pin, at: time, status: "blocked", reason: "sign-in-required" }),
    1,
  );
});

test("the console cannot contradict a signed installation or component", async () => {
  const { blockerFor } = await import("./receipt.ts");
  for (const reason of [
    "sign-in-required",
    "developer-signature-rejected",
    "installation-declined",
  ]) {
    assert.equal(blockerFor(reason, false, 0), reason);
    assert.equal(blockerFor(reason, true, 0), undefined);
    assert.equal(blockerFor(reason, true, 1), undefined);
  }
  const missing = "no-signed-component";
  assert.equal(blockerFor(missing, false, 0), undefined);
  assert.equal(blockerFor(missing, true, 0), missing);
  assert.equal(blockerFor(missing, true, 1), undefined);
  assert.equal(blockerFor("unknown", false, 0), undefined);
});

test("the reader rejects oversized streams even when times and counts agree", () => {
  for (const key of [
    "webhooks",
    "lifecycle",
    "components",
    "fetches",
  ] as const) {
    const record = structuredClone(control);
    const item =
      key === "lifecycle"
        ? { type: "STATUS_CHANGED", at: time + 2500 }
        : key === "webhooks"
          ? { at: time + 2500 }
          : record[key][0];
    while (record[key].length < 1024) (record[key] as unknown[]).push(item);
    if (key !== "fetches") record.counts[key] = 1024;
    assert.equal(receiptStatus(JSON.stringify(record)), 0, key);
    (record[key] as unknown[]).push(item);
    if (key !== "fetches") record.counts[key]++;
    assert.equal(receiptStatus(JSON.stringify(record)), 1, key);
  }
});
