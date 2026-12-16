import { isCanonicalLoopbackUrlString, isHttpsOrLoopbackHttp } from "../shared/loopback";
import {
  normalizeClockifyWebhookPath,
  type ClockifyLifecycleWebhookToken,
} from "./clockify-lifecycle";
import type { ClockifyWebhookAuthTokenLookup } from "./clockify-request-types";
import type { ClockifyCryptoKey } from "./clockify-crypto-key";

export type ClockifyAesGcmKey = Extract<
  ClockifyCryptoKey,
  { readonly algorithm: unknown; readonly usages: readonly string[] }
>;

export interface ClockifyInstallationContext {
  readonly workspaceId: string;
  readonly addonId: string;
  readonly addonUserId: string;
  readonly asUser: string;
  readonly apiUrl: string;
  readonly backendUrl?: string;
  readonly authToken: string;
  readonly installedAt: number;
  readonly webhooks?: readonly ClockifyLifecycleWebhookToken[];
}

export type ClockifyInstallationRecord = ClockifyInstallationContext;

export interface ClockifyInstallationDeleteInput {
  readonly workspaceId: string;
  readonly addonId: string;
  readonly installedAt?: number;
}

export type ClockifyInstallationDeleteResult = "deleted" | "missing" | "stale";

export interface ClockifyInstallationStore {
  load(workspaceId: string, addonId: string): Promise<ClockifyInstallationContext | null>;
  save(context: ClockifyInstallationContext): Promise<void>;
  delete(input: ClockifyInstallationDeleteInput): Promise<ClockifyInstallationDeleteResult>;
}

function storageKey(workspaceId: string, addonId: string): string {
  return `${encodeURIComponent(workspaceId)}:${encodeURIComponent(addonId)}`;
}

function cloneContext(context: ClockifyInstallationContext): ClockifyInstallationContext {
  const snapshot = { ...context };
  if (snapshot.webhooks) snapshot.webhooks = snapshot.webhooks.map((hook) => ({ ...hook }));
  return snapshot;
}

export class InMemoryClockifyInstallationStore implements ClockifyInstallationStore {
  private readonly records = new Map<string, ClockifyInstallationContext>();

  async load(workspaceId: string, addonId: string): Promise<ClockifyInstallationContext | null> {
    const context = this.records.get(storageKey(workspaceId, addonId));
    return context ? cloneContext(context) : null;
  }

  async save(context: ClockifyInstallationContext): Promise<void> {
    assertInstallationContext(context);
    const key = storageKey(context.workspaceId, context.addonId);
    const current = this.records.get(key);
    if (current && current.installedAt > context.installedAt) return;
    this.records.set(key, cloneContext(context));
  }

  async delete(input: ClockifyInstallationDeleteInput): Promise<ClockifyInstallationDeleteResult> {
    const key = storageKey(input.workspaceId, input.addonId);
    const current = this.records.get(key);
    if (!current) return "missing";
    if (input.installedAt !== undefined && input.installedAt !== current.installedAt)
      return "stale";
    this.records.delete(key);
    return "deleted";
  }
}

export interface ClockifyTokenCodec {
  encode(token: string, context?: string): Promise<string>;
  decode(encoded: string, context?: string): Promise<string>;
}

function bytesToBase64(bytes: Uint8Array): string {
  if (typeof globalThis.Buffer !== "undefined") {
    return globalThis.Buffer.from(bytes).toString("base64");
  }
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array<ArrayBuffer> {
  if (typeof globalThis.Buffer !== "undefined") {
    return new Uint8Array(globalThis.Buffer.from(value, "base64"));
  }
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

export function createClockifyAesGcmTokenCodec(
  key: ClockifyAesGcmKey,
  { keyId }: { readonly keyId?: string } = {},
): ClockifyTokenCodec {
  if (
    key.type !== "secret" ||
    key.algorithm.name !== "AES-GCM" ||
    ![128, 192, 256].includes((key.algorithm as AesKeyAlgorithm).length) ||
    !key.usages.includes("encrypt") ||
    !key.usages.includes("decrypt")
  ) {
    throw new Error(
      "Expected a 128-, 192-, or 256-bit secret AES-GCM key with encrypt and decrypt usages.",
    );
  }
  if (keyId !== undefined) assertNonEmpty(keyId, "key ID");
  const id = encodeURIComponent(keyId ?? "");
  const encoder = new TextEncoder();
  return {
    async encode(token, context) {
      assertNonEmpty(token, "auth token");
      const platform: { crypto?: Crypto } = globalThis;
      if (typeof platform.crypto?.getRandomValues !== "function")
        throw new Error("Web Crypto is required for token encryption.");
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const version2 = context !== undefined || keyId !== undefined;
      const ciphertext = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv, additionalData: version2 ? encoder.encode(context) : undefined },
        key,
        encoder.encode(token),
      );
      const prefix = version2 ? `enc:v2:${id}` : "enc:v1";
      return `${prefix}:${bytesToBase64(iv)}:${bytesToBase64(new Uint8Array(ciphertext))}`;
    },
    async decode(encoded, context) {
      const parts = encoded.split(":");
      const legacy = parts[1] === "v1" && parts.length === 4;
      const current = parts[1] === "v2" && parts.length === 5 && parts[2] === id;
      if (parts[0] !== "enc" || !(legacy || current)) {
        throw new Error("Invalid encrypted Clockify token encoding.");
      }
      const [iv, ciphertext] = parts.slice(-2);
      const plaintext = await crypto.subtle.decrypt(
        {
          name: "AES-GCM",
          iv: base64ToBytes(iv),
          additionalData: legacy ? undefined : encoder.encode(context),
        },
        key,
        base64ToBytes(ciphertext),
      );
      return new TextDecoder().decode(plaintext);
    },
  };
}

export function createRotatingClockifyTokenCodec(
  newCodec: ClockifyTokenCodec,
  oldCodec: ClockifyTokenCodec,
): ClockifyTokenCodec & { migrate(encoded: string, context?: string): Promise<string> } {
  async function decode(encoded: string, context?: string): Promise<string> {
    try {
      return await newCodec.decode(encoded, context);
    } catch (newError) {
      try {
        return await oldCodec.decode(encoded, context);
      } catch (oldError) {
        throw new AggregateError(
          [newError, oldError],
          "Both Clockify token codecs failed to decode the stored value.",
          { cause: oldError },
        );
      }
    }
  }
  return {
    encode: (token, context) => newCodec.encode(token, context),
    decode,
    migrate: async (encoded, context) => newCodec.encode(await decode(encoded, context), context),
  };
}

export { createRotatingClockifyTokenCodec as createClockifyRotatingTokenCodec };

function assertNonEmpty(value: string, field: string): void {
  if (value.trim() === "") throw new Error(`Clockify ${field} must not be empty.`);
}

function assertInstallationContext(context: ClockifyInstallationContext): void {
  assertNonEmpty(context.workspaceId, "workspace id");
  assertNonEmpty(context.addonId, "add-on id");
  assertNonEmpty(context.authToken, "auth token");
  assertNonEmpty(context.asUser, "asUser");
  assertNonEmpty(context.addonUserId, "addonUserId");
  if (!Number.isFinite(context.installedAt))
    throw new Error("Clockify installedAt must be finite.");
  assertServiceUrl(context.apiUrl, "apiUrl");
  if (context.backendUrl !== undefined) assertServiceUrl(context.backendUrl, "backendUrl");
  for (const webhook of context.webhooks ?? []) {
    assertNonEmpty(webhook.path, "webhook path");
    const webhookType: unknown = webhook.webhookType;
    if (webhookType !== "ADDON") {
      throw new Error("Clockify webhook type must be ADDON.");
    }
    assertNonEmpty(webhook.authToken, "webhook auth token");
  }
}

function assertServiceUrl(value: string, field: "apiUrl" | "backendUrl"): void {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`Clockify ${field} must be a valid URL.`);
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error(`Clockify ${field} must not include credentials, a query, or a fragment.`);
  }
  if (
    !isHttpsOrLoopbackHttp(url) ||
    (field === "backendUrl" && url.protocol === "http:" && !isCanonicalLoopbackUrlString(value))
  ) {
    throw new Error(`Clockify ${field} must use HTTPS outside canonical loopback hosts.`);
  }
}

export function createClockifyInstallationWebhookTokenLookup(
  store: Pick<ClockifyInstallationStore, "load">,
  path: string,
  options?: { readonly baseUrl?: string },
): ClockifyWebhookAuthTokenLookup {
  const base = options?.baseUrl && normalizeClockifyWebhookPath(new URL(options.baseUrl).pathname);
  const route = (path: string) => {
    const normalized = normalizeClockifyWebhookPath(path);
    if (base && normalized === base) return "/";
    return base && normalized.startsWith(base + "/") ? normalized.slice(base.length) : normalized;
  };
  const expected = route(path);
  return async ({ workspaceId, addonId }) => {
    const record = await store.load(workspaceId, addonId);
    if (record?.workspaceId !== workspaceId || record.addonId !== addonId) return undefined;
    return record.webhooks?.find((hook) => route(hook.path) === expected)?.authToken;
  };
}

async function transformTokens(
  record: ClockifyInstallationRecord,
  transform: (token: string, context: string) => Promise<string>,
): Promise<ClockifyInstallationRecord> {
  const metadata = [
    record.workspaceId,
    record.addonId,
    record.installedAt,
    record.apiUrl,
    record.backendUrl ?? "",
    record.asUser,
    record.addonUserId,
  ];
  const paths = record.webhooks?.map((hook) => hook.path) ?? [];
  const authToken = await transform(
    record.authToken,
    JSON.stringify([...metadata, "authToken", paths]),
  );
  if (!record.webhooks) return { ...record, authToken };
  const webhooks = await Promise.all(
    record.webhooks.map(async (hook, index) => ({
      ...hook,
      authToken: await transform(
        hook.authToken,
        JSON.stringify([...metadata, "webhook", index, hook.path]),
      ),
    })),
  );
  return { ...record, authToken, webhooks };
}

export function wrapClockifyInstallationStoreWithEncryption(
  store: ClockifyInstallationStore,
  codec: ClockifyTokenCodec,
  onDecodeError?: (error: unknown, workspaceId: string, addonId: string) => void,
): ClockifyInstallationStore {
  return {
    async load(workspaceId, addonId) {
      const stored = await store.load(workspaceId, addonId);
      if (!stored) return null;
      try {
        const snapshot = cloneContext(stored);
        if (snapshot.workspaceId !== workspaceId || snapshot.addonId !== addonId) {
          throw new Error(
            "Stored Clockify installation identity does not match the requested row.",
          );
        }
        const decoded = await transformTokens(snapshot, (token, aad) => codec.decode(token, aad));
        assertInstallationContext(decoded);
        return decoded;
      } catch (error) {
        try {
          onDecodeError?.(error, workspaceId, addonId);
        } catch {
          return null;
        }
        return null;
      }
    },
    async save(context) {
      const snapshot = cloneContext(context);
      assertInstallationContext(snapshot);
      await store.save(await transformTokens(snapshot, (token, aad) => codec.encode(token, aad)));
    },
    delete(input) {
      return store.delete(input);
    },
  };
}
