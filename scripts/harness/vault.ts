import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  createClockifyAesGcmTokenCodec,
  wrapClockifyInstallationStoreWithEncryption,
} from "@apet97/clockify-addon-sdk";
import { createSqliteClockifyStores } from "@apet97/clockify-addon-sdk/stores/sqlite";

// Keep both the keyed comparison and its reference digest in this process only.
function watchCredential(initial: string) {
  const key = randomBytes(32);
  const digest = (s: string) => createHmac("sha256", key).update(s).digest();
  const before = digest(initial);
  return (current: string) => !timingSafeEqual(before, digest(current));
}

export async function openVault(directory: string) {
  mkdirSync(directory, { mode: 0o700, recursive: true });
  const dir = lstatSync(directory);
  if (!dir.isDirectory() || (dir.mode & 0o077) !== 0)
    throw new Error("Use a private storage directory.");
  const keyPath = join(directory, "key");
  const db = join(directory, "installations.sqlite");
  if (!existsSync(keyPath)) {
    if (existsSync(db))
      throw new Error("Installation key missing. Restore it before serving.");
    writeFileSync(keyPath, randomBytes(32), { flag: "wx", mode: 0o600 });
  }
  const info = lstatSync(keyPath);
  if (!info.isFile() || info.size !== 32 || (info.mode & 0o077) !== 0)
    throw new Error("Invalid installation key file.");
  const key = await crypto.subtle.importKey(
    "raw",
    readFileSync(keyPath),
    "AES-GCM",
    false,
    ["encrypt", "decrypt"],
  );
  const codec = createClockifyAesGcmTokenCodec(key);
  const {
    installations: storage,
    settings,
    close,
  } = await createSqliteClockifyStores(db);
  return {
    installations: wrapClockifyInstallationStoreWithEncryption(storage, codec),
    getStatus: storage.getStatus.bind(storage),
    setStatus: storage.setStatus.bind(storage),
    settings,
    close,
    watchCredential,
  };
}

export type Vault = Awaited<ReturnType<typeof openVault>>;
