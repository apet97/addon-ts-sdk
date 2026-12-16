import { isHttpsOrLoopbackHttp } from "../shared/loopback";
import type { AddonResponse } from "../shared/response";

export interface ClockifySecurityHeaderOptions {
  readonly frameAncestors?: readonly string[];
  readonly contentSecurityPolicy?: Readonly<Record<string, readonly string[]>>;
  /** Exact WebSocket origins for connect-src. Use "none" to omit sockets. */
  readonly socketPolicy?: "none" | readonly string[];
  /** Exact HTTP origins for connect-src. The policy always includes 'self'. */
  readonly connectPolicy?: readonly string[];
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
    throw new Error("Invalid CSP directive value.");
  }
}

function directive(name: string, values: readonly string[]): string {
  if (!DIRECTIVE_NAME.test(name)) throw new Error(`Invalid CSP directive name: ${name}`);
  values.forEach(assertDirectiveValue);
  return `${name} ${values.join(" ")}`;
}

function assertOrigin(value: string, socket = false): void {
  assertDirectiveValue(value);
  const url = new URL(value);
  if (url.hostname.includes("*") || url.origin !== value) {
    throw new Error("Use exact CSP origins without paths.");
  }
  const secure = socket
    ? url.protocol === "wss:" ||
      (url.protocol === "ws:" && ["localhost", "127.0.0.1"].includes(url.hostname))
    : isHttpsOrLoopbackHttp(url);
  if (!secure) {
    throw new Error("CSP origins require HTTPS or WSS outside localhost.");
  }
}

function addConnections(
  sources: Set<string>,
  socket: boolean,
  values: readonly string[] = [],
): void {
  if (!Array.isArray(values)) throw new TypeError("Expected an array of CSP origins.");
  for (const value of values) {
    assertOrigin(value, socket);
    sources.add(value);
  }
}

export function buildClockifySecurityHeaders(
  options: ClockifySecurityHeaderOptions = {},
): Record<string, string> {
  const configured = options.frameAncestors ?? ["'none'"];
  if (!Array.isArray(configured) || !configured.length)
    throw new Error("Expected at least one frame ancestor.");
  const frameAncestors: string[] = [...configured];
  for (const value of frameAncestors) {
    if (value !== "'none'" && value !== "'self'") assertOrigin(value);
  }
  const customPolicies = Object.entries(options.contentSecurityPolicy ?? {});
  const { socketPolicy, connectPolicy } = options;
  const manageConnections = socketPolicy !== undefined || connectPolicy !== undefined;
  for (const [name] of customPolicies) {
    if (MANAGED_CSP_DIRECTIVES.has(name) || (manageConnections && name === "connect-src")) {
      throw new Error(
        `Custom contentSecurityPolicy cannot override managed CSP directive ${name}.`,
      );
    }
  }
  if (manageConnections) {
    const sources = new Set(["'self'"]);
    if (socketPolicy !== "none") addConnections(sources, true, socketPolicy);
    addConnections(sources, false, connectPolicy);
    customPolicies.push(["connect-src", [...sources]]);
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
