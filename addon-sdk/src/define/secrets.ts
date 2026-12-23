import {
  createClockifyAesGcmTokenCodec,
  type ClockifyTokenCodec,
} from "../clockify/clockify-installation-store";
import { AddonStorageError } from "../shared/errors";
import type { WorkspaceData } from "./kit";
import { KIT_COLLECTIONS } from "./kit-collections";

/**
 * The add-on's own secrets of one installation, such as a signing secret, the token of a bot or a private calendar
 * address. The kit encrypts each value with the key that protects the installation token. Uninstall deletes them.
 */
export interface AddonSecrets {
  /** The secret with this name, or `undefined`. */
  get(name: string): Promise<string | undefined>;
  /** Save a secret, or replace it. For one secret per person, put the user ID in the name. */
  put(name: string, value: string): Promise<void>;
  /** Delete a secret. Returns whether there was one. */
  delete(name: string): Promise<boolean>;
}

let processCodec: Promise<ClockifyTokenCodec> | undefined;
/** A key of this process, for memory storage, which ends with the process too. */
const memoryCodec = () =>
  (processCodec ??= crypto.subtle
    .generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"])
    .then((key) => createClockifyAesGcmTokenCodec(key)));

export const secretContext = (workspaceId: string, addonId: string, name: string) =>
  JSON.stringify(["addon-secret", workspaceId, addonId, name]);

/** Secrets kept in `storage`. The name and the installation are authenticated, so a value read in another place fails. */
export function addonSecrets(
  storage: WorkspaceData,
  workspaceId: string,
  addonId: string,
  codec: ClockifyTokenCodec | undefined,
  durable: boolean,
): AddonSecrets {
  async function sealer() {
    if (codec) return codec;
    if (durable) throw new AddonStorageError("ctx.secrets needs the token codec of the SQL store.");
    return memoryCodec();
  }
  const context = (name: string) => secretContext(workspaceId, addonId, name);
  return {
    async get(name) {
      const item = await storage.get<string>(KIT_COLLECTIONS.secrets, name);
      if (!item) return undefined;
      const { decode } = await sealer();
      try {
        return await decode(item.value, context(name));
      } catch (cause) {
        throw new AddonStorageError(
          `Cannot read the secret ${name} with the configured token codec. Save the secret again, or configure the key that saved it.`,
          { cause },
        );
      }
    },
    async put(name, value) {
      if (typeof value !== "string" || !value)
        throw new TypeError("Save a secret as text. To remove it, call delete.");
      const { encode } = await sealer();
      await storage.put(KIT_COLLECTIONS.secrets, name, await encode(value, context(name)));
    },
    delete: (name) => storage.delete(KIT_COLLECTIONS.secrets, name),
  };
}
