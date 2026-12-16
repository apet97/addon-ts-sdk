export interface AddonResponse {
  readonly status?: number;
  readonly headers?: Record<string, string | readonly string[]>;
  readonly body?: string | Uint8Array | object | null;
}

export function isJsonBody(body: unknown): boolean {
  if (typeof body !== "object" || body === null || body instanceof Uint8Array) return false;
  if (Array.isArray(body)) return true;

  if (body instanceof Date) return true;
  const proto = Object.getPrototypeOf(body);
  return proto === Object.prototype || proto === null;
}

export function encodeAddonResponseBody(
  response: AddonResponse,
  method?: string,
): {
  body: string | Uint8Array | null;
  json: boolean;
} {
  const { body, status } = response;
  if (
    method?.toUpperCase() === "HEAD" ||
    body == null ||
    (status !== undefined && status < 200) ||
    status === 204 ||
    status === 205 ||
    status === 304
  )
    return { body: null, json: false };
  if (typeof body === "string" || body instanceof Uint8Array) return { body, json: false };
  if (body instanceof ArrayBuffer) return { body: new Uint8Array(body), json: false };
  if (isJsonBody(body)) {
    const encoded: unknown = JSON.stringify(body);
    if (typeof encoded === "string") return { body: encoded, json: true };
  }
  throw new TypeError("Unsupported add-on response body.");
}
