import { isCanonicalLoopbackUrlString } from "../shared/loopback";

export interface ClockifyPublicOriginOptions {
  readonly publicBaseUrl?: string;
  readonly requestUrl?: string;
  readonly allowLocalRequestOrigin?: boolean;
}

export function resolveClockifyPublicOrigin(options: ClockifyPublicOriginOptions): string {
  if (options.publicBaseUrl?.trim()) {
    const configured = URL.parse(options.publicBaseUrl);
    if (configured?.protocol !== "https:")
      throw new Error("Use an https:// URL for PUBLIC_BASE_URL.");
    if (configured.username || configured.password)
      throw new Error("Remove the user name and password from PUBLIC_BASE_URL.");
    // The manifest has only the origin, so Clockify would call another place on this host.
    if (configured.pathname !== "/" || configured.search || configured.hash)
      throw new Error(
        "Use only the origin for PUBLIC_BASE_URL, without a path. The add-on needs its own host name.",
      );
    return configured.origin;
  }
  if (!options.allowLocalRequestOrigin)
    throw new Error(
      "Set PUBLIC_BASE_URL to the public HTTPS origin of the add-on, or set ALLOW_LOCAL_REQUEST_ORIGIN=true for local development.",
    );
  if (!options.requestUrl)
    throw new Error("A request URL is required for local request-origin resolution.");
  const request = new URL(options.requestUrl);
  if (request.username || request.password) {
    throw new Error("Request URLs used for public origins must not contain credentials.");
  }
  if (request.protocol !== "http:" && request.protocol !== "https:")
    throw new Error("Local request origins must use HTTP or HTTPS.");
  if (!isCanonicalLoopbackUrlString(options.requestUrl))
    throw new Error(
      "Request-derived public origins are limited to canonical local development hosts.",
    );
  return request.origin;
}
