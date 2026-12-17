const GLOBAL_API = "https://api.clockify.me";
const GLOBAL_REPORTS = "https://reports.api.clockify.me";
const GLOBAL_PTO = "https://pto.api.clockify.me";
export const DEVELOPER = "https://developer.clockify.me";
const REGIONS = ["euc1", "use2", "euw2", "apse2"] as const;

export interface ServiceOriginOptions {
  readonly developer?: boolean;
  readonly developerWorkspaceId?: string;
  /** Exact HTTP origin of a local emulator. Requires developer mode. */
  readonly localEmulatorOrigin?: string;
}

export interface ServiceOriginInput extends ServiceOriginOptions {
  readonly backendUrl: string;
  readonly reportsUrl: string;
  readonly ptoUrl?: string;
  readonly parentOrigin: string;
  readonly workspaceId: string;
}

interface Services {
  readonly api: string;
  readonly reports: string;
  readonly pto?: string;
  readonly parent: string;
}

export type ServiceOrigins = Services &
  (
    | { readonly kind: "global" }
    | { readonly kind: "regional"; readonly region: (typeof REGIONS)[number] }
    | { readonly kind: "developer" }
  );

function address(raw: string, local?: string): URL {
  if (typeof raw !== "string" || !URL.canParse(raw))
    throw new TypeError("Invalid Clockify address.");
  const url = new URL(raw);
  if (
    (url.origin !== local && (url.protocol !== "https:" || url.port)) ||
    (raw !== url.origin && raw !== url.origin + url.pathname)
  ) {
    throw new TypeError(
      "Use an exact Clockify address without credentials, port, query or fragment.",
    );
  }
  return url;
}

function regionOf(origin: string) {
  return REGIONS.find((region) => origin === "https://" + region + ".clockify.me");
}

function versioned(url: URL, prefix: string): string {
  const path = url.pathname.replace(/\/$/, "");
  if (path !== prefix && path !== prefix + "/v1")
    throw new TypeError("Invalid Clockify service path.");
  return url.origin + prefix + "/v1";
}

/** Validate signed service URLs against the configured parent and deployment. */
export function serviceOrigins(
  input: ServiceOriginInput,
  options?: ServiceOriginOptions,
): ServiceOrigins {
  const { developer, developerWorkspaceId, localEmulatorOrigin: local } = { ...input, ...options };
  const { workspaceId, parentOrigin: parent } = input;
  if (typeof workspaceId !== "string" || !workspaceId.trim())
    throw new TypeError("Missing Clockify workspace.");
  if (
    local !== undefined &&
    (developer !== true || !/^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?$/.test(local))
  ) {
    throw new TypeError("Use a loopback origin for the developer emulator.");
  }
  const api = address(input.backendUrl, local);
  const reports = address(input.reportsUrl, local);
  const pto = input.ptoUrl === undefined ? undefined : address(input.ptoUrl, local);
  if (address(parent, local).origin !== parent)
    throw new TypeError("Use a bare Clockify parent origin.");
  const services = {
    api: versioned(api, "/api"),
    reports: versioned(reports, reports.origin === GLOBAL_REPORTS ? "" : "/report"),
    ...(pto && { pto: versioned(pto, pto.pathname.startsWith("/pto") ? "/pto" : "") }),
    parent,
  };
  if (developer === true) {
    const origin = local ?? DEVELOPER;
    if (
      (developerWorkspaceId !== undefined && developerWorkspaceId !== workspaceId) ||
      api.origin !== origin ||
      reports.origin !== origin ||
      parent !== origin ||
      (pto && pto.origin !== origin)
    ) {
      throw new TypeError("Check the Clockify developer workspace and origins.");
    }
    return { kind: "developer", ...services };
  }
  const region = regionOf(api.origin);
  const reportOrigin = region ? api.origin : GLOBAL_REPORTS;
  if (
    (!region && api.origin !== GLOBAL_API) ||
    parent === DEVELOPER ||
    !/^https:\/\/[a-z0-9-]+\.clockify\.me$/.test(parent) ||
    (reports.origin !== reportOrigin && (reports.origin !== parent || regionOf(parent))) ||
    (pto && pto.origin !== GLOBAL_PTO && !(region && pto.origin === api.origin))
  ) {
    throw new TypeError("Check the Clockify service region and parent.");
  }
  return region ? { kind: "regional", region, ...services } : { kind: "global", ...services };
}
