import { parseVerifiedHttpUrl } from "../shared/loopback";
import type { AddonRequest } from "../shared/request";
import type { ClockifyAddonClaims, ClockifyWorkspaceRole } from "./clockify-signature-parser";

export const ClockifyHeaders = {
  SIGNATURE: "clockify-signature",
  WEBHOOK_EVENT_TYPE: "clockify-webhook-event-type",
  LIFECYCLE_TOKEN: "x-addon-lifecycle-token",
  ADDON_TOKEN: "x-addon-token",
} as const;

export const ClockifyQueryParams = {
  AUTH_TOKEN: "auth_token",
} as const;

export interface ClockifyEnvironmentContext {
  backendUrl?: string;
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
}

export function getClockifyHeader(
  headers: AddonRequest["headers"],
  name: string,
): string | undefined {
  return getClockifyHeaderValues(headers, name)[0];
}

export function getClockifyHeaderValues(headers: AddonRequest["headers"], name: string): string[] {
  const expected = name.toLowerCase();
  const values: string[] = [];

  for (const headerName of Object.keys(headers)) {
    if (headerName.toLowerCase() !== expected) continue;
    const value = headers[headerName];
    for (const raw of Array.isArray(value) ? value : [value]) {
      if (raw === undefined) continue;
      for (const part of raw.split(",")) {
        const trimmed = part.trim();
        if (trimmed) values.push(trimmed);
      }
    }
  }

  return values;
}

export function getClockifyQueryParam(
  query: AddonRequest["query"],
  name: string,
): string | undefined {
  return query?.get(name) ?? undefined;
}

export function isClockifyAdminRole(role: unknown): boolean {
  if (typeof role !== "string") return false;
  const normalized = role.trim().toLowerCase();
  return normalized === "owner" || normalized === "admin";
}

export function isClockifyWorkspaceAdmin(
  claims: Pick<ClockifyAddonClaims, "workspaceRole">,
): boolean {
  return typeof claims.workspaceRole === "string" && isClockifyAdminRole(claims.workspaceRole);
}

function normalizeClockifyVersionedBaseUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const root = value.trim();
  if (root === "") return undefined;

  let url: URL;
  try {
    url = parseVerifiedHttpUrl(root);
  } catch {
    return undefined;
  }

  if (url.search !== "" || url.hash !== "") {
    return undefined;
  }

  const pathname = url.pathname.replace(/\/+$/, "");
  url.pathname = pathname.endsWith("/v1") ? pathname : `${pathname}/v1`;
  url.search = "";
  url.hash = "";
  return url.toString();
}

export function resolveClockifyApiBaseUrl(input: {
  apiUrl?: string;
  backendUrl?: string;
}): string | undefined {
  return (
    normalizeClockifyVersionedBaseUrl(input.apiUrl) ??
    normalizeClockifyVersionedBaseUrl(input.backendUrl)
  );
}

export function resolveClockifyReportsBaseUrl(input: { reportsUrl?: string }): string | undefined {
  return normalizeClockifyVersionedBaseUrl(input.reportsUrl);
}

export function getClockifyEnvironmentContext(
  claims: ClockifyAddonClaims,
): ClockifyEnvironmentContext {
  return {
    backendUrl: claims.backendUrl,
    ptoUrl: claims.ptoUrl,
    reportsUrl: claims.reportsUrl,
    locationsUrl: claims.locationsUrl,
    screenshotsUrl: claims.screenshotsUrl,
    workspaceId: claims.workspaceId,
    addonId: claims.addonId,
    user: claims.user,
    workspaceRole: claims.workspaceRole,
    language: claims.language,
    theme: claims.theme,
  };
}
