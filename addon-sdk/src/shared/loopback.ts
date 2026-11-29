import { hasAsciiControl } from "./path";
function stripIpv6Brackets(hostname: string): string {
  return hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname;
}

export function isCanonicalLoopbackHostname(hostname: string): boolean {
  const normalized = stripIpv6Brackets(hostname);
  return normalized === "localhost" || normalized === "127.0.0.1" || normalized === "::1";
}

export function isHttpsOrLoopbackHttp(url: URL): boolean {
  return (
    url.protocol === "https:" ||
    (url.protocol === "http:" && isCanonicalLoopbackHostname(url.hostname))
  );
}

export function isCanonicalLoopbackUrlString(value: string): boolean {
  const trimmed = value.trim();
  const host = /^https?:\/\/(\[[^\]]+\]|[^:/?#\\]+)(?::[0-9]+)?(?:[/?#]|$)/i.exec(trimmed)?.[1];
  if (
    !host ||
    !isCanonicalLoopbackHostname(host) ||
    trimmed.includes("\\") ||
    hasAsciiControl(trimmed)
  )
    return false;
  try {
    return new URL(trimmed).hostname === host;
  } catch {
    return false;
  }
}

export function parseVerifiedHttpUrl(value: string): URL {
  const url = new URL(value);
  if (url.username || url.password) throw new Error("URL must not contain credentials.");
  if (
    url.protocol !== "https:" &&
    !(url.protocol === "http:" && isCanonicalLoopbackUrlString(value))
  ) {
    throw new Error("URL must use HTTPS outside canonical loopback hosts.");
  }
  return url;
}
