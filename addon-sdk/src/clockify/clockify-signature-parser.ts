import { brandClass } from "../shared/brand";
import { once } from "../shared/once";
import type { ClockifyCryptoKey, ClockifyPublicKeyInput } from "./clockify-crypto-key";

export const ClockifySignatureClaims = {
  TYPE: "type",
  BACKEND_URL: "backendUrl",
  PTO_URL: "ptoUrl",
  REPORTS_URL: "reportsUrl",
  LOCATIONS_URL: "locationsUrl",
  SCREENSHOTS_URL: "screenshotsUrl",
  WORKSPACE_ID: "workspaceId",
  ADDON_ID: "addonId",
  USER_ID: "user",
  WORKSPACE_ROLE: "workspaceRole",
  LANGUAGE: "language",
  THEME: "theme",
} as const;

export const CLOCKIFY_JWT_ISSUER = "clockify";
export const CLOCKIFY_JWT_ADDON_TYPE = "addon";

/**
 * The roles that a page's token names. A team manager's token says `REGULAR_USER`, like a plain member's (measured).
 * `users.list` with `include-roles` names the team managers.
 */
export type ClockifyWorkspaceRole = "OWNER" | "ADMIN" | "REGULAR_USER";

export interface ClockifyAddonClaims {
  type: "addon";
  iss: "clockify";
  sub: string;
  exp?: number;
  backendUrl?: string;
  apiUrl?: string;
  ptoUrl?: string;
  reportsUrl?: string;
  locationsUrl?: string;
  screenshotsUrl?: string;
  workspaceId?: string;
  addonId?: string;
  user?: string;
  workspaceRole?: ClockifyWorkspaceRole;
  language?: string;
  theme?: string;
  /**
   * The viewer's IANA time zone, if a component token carries it. The owner's component token on
   * developer.clockify.me had no such claim (measured 2026-12-20), so handlers fall back to UTC.
   */
  timezone?: string;
  [claim: string]: unknown;
}

const importedKeys = new Map<string, Promise<ClockifyCryptoKey>>();
const loadJose = /* @__PURE__ */ once(() => import("jose"));

export class ClockifySignatureParser {
  static {
    brandClass(this, "ClockifySignatureParser");
  }

  private readonly addonKey: string;
  private readonly publicKey: ClockifyPublicKeyInput;

  constructor(addonKey: string, publicKey: ClockifyPublicKeyInput) {
    if (addonKey.trim() === "") {
      throw new Error("Clockify add-on key must not be empty.");
    }
    this.addonKey = addonKey;
    this.publicKey = publicKey;
  }

  async parseClaims(token: string): Promise<ClockifyAddonClaims> {
    const { jwtVerify, importSPKI } = await loadJose();

    let key: ClockifyCryptoKey;
    if (typeof this.publicKey === "string") {
      const pem = this.publicKey;
      let pending = importedKeys.get(pem);
      if (!pending) {
        pending = importSPKI(pem, "RS256").catch((error: unknown) => {
          importedKeys.delete(pem);
          throw error;
        });
        importedKeys.set(pem, pending);
      }
      key = await pending;
    } else {
      key = this.publicKey;
    }

    const { payload } = await jwtVerify(token, key, {
      algorithms: ["RS256"],
      issuer: CLOCKIFY_JWT_ISSUER,
      subject: this.addonKey,
    });

    if (payload.type !== CLOCKIFY_JWT_ADDON_TYPE) {
      throw new Error("Invalid token type.");
    }

    for (const name of [
      "workspaceRole",
      "backendUrl",
      "apiUrl",
      "language",
      "theme",
      "ptoUrl",
      "reportsUrl",
      "locationsUrl",
      "screenshotsUrl",
      "workspaceId",
      "addonId",
      "user",
    ]) {
      if (typeof payload[name] !== "string") delete payload[name];
    }
    return payload as ClockifyAddonClaims;
  }
}
