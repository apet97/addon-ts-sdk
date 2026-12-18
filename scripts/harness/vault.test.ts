import assert from "node:assert/strict";
import {
  mkdtempSync,
  writeFileSync,
  chmodSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  unlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openVault } from "./vault.ts";

test("installations survive restart, replace both secrets, and leave no plaintext in SQLite", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "platform-vault-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const ids = { workspaceId: "workspace", addonId: "addon" };
  const installation = {
    ...ids,
    installedAt: 1700000000000,
    asUser: "owner",
    addonUserId: "user",
    apiUrl: "https://developer.clockify.me/api/v1",
    backendUrl: "https://developer.clockify.me/api",
    authToken: "fixture-first-installation",
    webhooks: [
      {
        path: "/one",
        webhookType: "ADDON" as const,
        authToken: "fixture-first-hook",
      },
    ],
  };
  const replacement = {
    ...installation,
    installedAt: installation.installedAt + 1,
    authToken: "fixture-second-installation",
    webhooks: [
      { ...installation.webhooks[0], authToken: "fixture-second-hook" },
    ],
  };
  let vault = await openVault(directory);
  try {
    await vault.installations.save(installation);
    vault.close();
    vault = await openVault(directory);
    const load = () => vault.installations.load(ids.workspaceId, ids.addonId);
    assert.deepEqual(await load(), installation);
    const changed = vault.watchCredential(installation.authToken);
    assert.equal(changed((await load())!.authToken), false);
    await vault.installations.save(replacement);
    assert.equal(changed((await load())!.authToken), true);
    assert.deepEqual(await load(), replacement);
    for (const file of readdirSync(directory)) {
      if (file === "key")
        assert.equal(statSync(join(directory, file)).mode & 0o777, 0o600);
      const bytes = readFileSync(join(directory, file));
      assert.ok(
        !bytes.includes("fixture-"),
        "A credential was stored in plaintext",
      );
    }
    const stale = await vault.installations.delete({
      ...ids,
      installedAt: installation.installedAt,
    });
    assert.equal(stale, "stale");
    assert.deepEqual(await load(), replacement);
    await vault.installations.delete(ids);
    assert.equal(await load(), null);
  } finally {
    vault.close();
  }
  unlinkSync(join(directory, "key"));
  await assert.rejects(openVault(directory), /missing/i);
});

test("do not write over a readable database with the wrong key or insecure file permissions", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "platform-vault-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  chmodSync(dir, 0o755);
  await assert.rejects(openVault(dir), /private/);
  chmodSync(dir, 0o700);
  const first = await openVault(dir);
  try {
    await first.installations.save({
      workspaceId: "w",
      addonId: "a",
      installedAt: 1700000000000,
      asUser: "owner",
      addonUserId: "user",
      apiUrl: "https://developer.clockify.me/api/v1",
      authToken: "fixture-key-probe",
    });
  } finally {
    first.close();
  }
  const path = join(dir, "key"),
    original = readFileSync(path);
  chmodSync(path, 0o644);
  await assert.rejects(openVault(dir), /Invalid/);
  chmodSync(path, 0o600);
  writeFileSync(path, "short");
  await assert.rejects(openVault(dir), /Invalid/);
  writeFileSync(path, Buffer.alloc(32));
  await assert.rejects(
    openVault(dir).then((v) => v.close()),
    /decrypt/,
  );
  writeFileSync(path, original);
  const restored = await openVault(dir);
  try {
    assert.ok(await restored.installations.load("w", "a"));
  } finally {
    restored.close();
  }
});
