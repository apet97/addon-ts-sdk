import type { ClockifyCryptoKey, ClockifyPrivateKeyInput } from "../clockify/clockify-crypto-key";
import type { ClockifyInstalledLifecyclePayload } from "../clockify/clockify-lifecycle";
import { ClockifyHeaders, ClockifyQueryParams } from "../clockify/clockify-request-wire";
import type { AddonRequest } from "../shared/request";

export interface ClockifyTestKeys {
  publicKey: ClockifyCryptoKey;
  privateKey: ClockifyPrivateKeyInput;
  pem: string;
}

export async function generateTestKeys(): Promise<ClockifyTestKeys> {
  const { generateKeyPair, exportSPKI } = await import("jose");
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const pem = await exportSPKI(publicKey);
  return { publicKey, privateKey, pem };
}

export function createTestComponentRequest(
  token: string,
  overrides: Partial<AddonRequest> = {},
): AddonRequest {
  const query = new URLSearchParams({ [ClockifyQueryParams.AUTH_TOKEN]: token });
  return {
    method: "GET",
    path: "/component",
    headers: {},
    query,
    ...overrides,
  };
}

export function createTestLifecycleRequest(
  token: string,
  payload: unknown,
  overrides: Partial<AddonRequest> = {},
): AddonRequest {
  return {
    method: "POST",
    path: "/lifecycle",
    headers: { [ClockifyHeaders.LIFECYCLE_TOKEN]: token },
    body: payload,
    ...overrides,
  };
}

export function createTestWebhookRequest(
  token: string,
  eventType: string,
  payload: unknown,
  overrides: Partial<AddonRequest> = {},
): AddonRequest {
  return {
    method: "POST",
    path: "/webhook",
    headers: {
      [ClockifyHeaders.SIGNATURE]: token,
      [ClockifyHeaders.WEBHOOK_EVENT_TYPE]: eventType,
    },
    body: payload,
    ...overrides,
  };
}

export function buildInstalledPayload(
  overrides: Partial<ClockifyInstalledLifecyclePayload> = {},
): ClockifyInstalledLifecyclePayload {
  return {
    addonId: "addon-test",
    authToken: "installation-secret",
    workspaceId: "ws-test",
    asUser: "user-test",
    apiUrl: "https://api.clockify.me/api",
    addonUserId: "addon-user-test",
    ...overrides,
  };
}

export async function signTestToken(
  privateKey: ClockifyPrivateKeyInput,
  addonKey: string,
  claims: Record<string, unknown> = {},
  expiresIn: string | { readonly includeExpiration?: boolean; readonly expiresIn?: string } = "30m",
  options: boolean | { readonly includeExpiration?: boolean } = true,
) {
  const { SignJWT } = await import("jose");

  const policy = typeof expiresIn === "string" ? options : expiresIn;
  const includeExpiration =
    typeof policy === "boolean" ? policy : (policy.includeExpiration ?? true);
  const payload = { type: "addon", ...claims } as Record<string, unknown>;
  if (!includeExpiration) delete payload.exp;
  const token = new SignJWT(payload)
    .setProtectedHeader({ alg: "RS256" })
    .setIssuer("clockify")
    .setSubject(addonKey);
  if (includeExpiration)
    token.setExpirationTime(
      typeof expiresIn === "string" ? expiresIn : (expiresIn.expiresIn ?? "30m"),
    );
  return token.sign(privateKey);
}

export {
  INVARIANT_UNINSTALL_DATA,
  INVARIANT_UNINSTALL_INSTALLATION,
  INVARIANT_UPGRADE_INSTALLATION,
  assertInvariants,
  checkInvariants,
  defineInvariants,
  formatInvariantReport,
  migrationTables,
  seededRandom,
  type AddonInvariant,
  type InvariantActor,
  type CheckInvariantsOptions,
  type InvariantEmulator,
  type InvariantFailure,
  type InvariantFault,
  type InvariantPhase,
  type InvariantRandom,
  type InvariantReport,
  type InvariantStep,
  type InvariantUpgrade,
  type InvariantWorld,
} from "./invariants";
