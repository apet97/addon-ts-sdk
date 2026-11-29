import { isHttpsOrLoopbackHttp } from "../shared/loopback";
import type { AddonResponse } from "../shared/response";

export interface ClockifySecurityHeaderOptions {
  readonly frameAncestors?: readonly string[];
  readonly contentSecurityPolicy?: Readonly<Record<string, readonly string[]>>;
}

const FORBIDDEN_DIRECTIVE_VALUE = /[;,\r\n]/;
const DIRECTIVE_NAME = /^[a-z][a-z0-9-]*$/;
const MANAGED_CSP_DIRECTIVES = new Set([
  "default-src",
  "base-uri",
  "form-action",
  "frame-ancestors",
]);

function browserSecurityHeaders(): Record<string, string> {
  return {
    "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
    "cache-control": "no-store",
  };
}

function assertDirectiveValue(value: string): void {
  if (value.trim() === "" || FORBIDDEN_DIRECTIVE_VALUE.test(value)) {
    throw new Error(`Invalid CSP directive value: ${JSON.stringify(value)}`);
  }
}

function directive(name: string, values: readonly string[]): string {
  if (!DIRECTIVE_NAME.test(name)) throw new Error(`Invalid CSP directive name: ${name}`);
  values.forEach(assertDirectiveValue);
  return `${name} ${values.join(" ")}`;
}

function assertFrameAncestor(value: string): void {
  assertDirectiveValue(value);
  if (value === "'none'" || value === "'self'") return;
  const url = new URL(value);
  if (url.hostname.includes("*")) throw new Error("CSP frame ancestors must be exact origins.");
  if (url.origin !== value) throw new Error("CSP frame ancestors must be origins without paths.");
  if (!isHttpsOrLoopbackHttp(url)) {
    throw new Error("CSP frame ancestors must use HTTPS outside localhost.");
  }
}

export function buildClockifySecurityHeaders(
  options: ClockifySecurityHeaderOptions = {},
): Record<string, string> {
  const configured = options.frameAncestors ?? ["'none'"];
  if (!Array.isArray(configured) || !configured.length)
    throw new Error("Expected at least one frame ancestor.");
  const frameAncestors: string[] = [...configured];
  for (const value of frameAncestors) assertFrameAncestor(value);
  const customPolicies = Object.entries(options.contentSecurityPolicy ?? {});
  for (const [name] of customPolicies) {
    if (MANAGED_CSP_DIRECTIVES.has(name)) {
      throw new Error(
        `Custom contentSecurityPolicy cannot override managed CSP directive ${name}.`,
      );
    }
  }
  const policies: Array<[string, readonly string[]]> = [
    ["default-src", ["'none'"]],
    ["base-uri", ["'none'"]],
    ["form-action", ["'none'"]],
    ["frame-ancestors", frameAncestors],
    ...customPolicies,
  ];
  return {
    "content-security-policy": policies.map(([name, values]) => directive(name, values)).join("; "),
    ...browserSecurityHeaders(),
  };
}

export function createClockifyHtmlResponse(
  body: string,
  options: ClockifySecurityHeaderOptions & { readonly status?: number } = {},
): AddonResponse {
  return {
    status: options.status ?? 200,
    headers: {
      ...buildClockifySecurityHeaders(options),
      "content-type": "text/html; charset=utf-8",
    },
    body,
  };
}

export function createClockifyJsonResponse(
  body: object | null,
  options: { readonly status?: number } = {},
): AddonResponse {
  return {
    status: options.status ?? 200,
    headers: {
      ...browserSecurityHeaders(),
      "content-type": "application/json; charset=utf-8",
    },
    body,
  };
}

export function createClockifyComponentHtmlResponse(
  html: string,
  options: Omit<ClockifySecurityHeaderOptions, "frameAncestors"> & {
    readonly parentOrigin: string | readonly string[];
    readonly status?: number;
  },
): AddonResponse {
  const { parentOrigin, ...security } = options;
  const origins = Array.isArray(parentOrigin) ? [...parentOrigin] : [parentOrigin];
  if (
    !origins.length ||
    origins.some((value) => typeof value !== "string" || value === "'none'" || value === "'self'")
  ) {
    throw new Error("A component response requires at least one exact parent origin.");
  }
  return createClockifyHtmlResponse(html, { ...security, frameAncestors: origins });
}

export function escapeClockifyHtmlText(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
