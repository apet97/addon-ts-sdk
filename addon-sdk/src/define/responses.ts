import { createClockifyJsonResponse } from "../clockify/clockify-security";
import type { AddonResponse } from "../shared/response";

export type HandlerResult =
  AddonResponse | Response | object | string | number | boolean | null | void;
export type Result = HandlerResult | Promise<HandlerResult>;

const responseKind = Symbol.for("@apet97/clockify-addon-sdk/handler-response");

export interface JsonResult<T> {
  readonly [responseKind]: "json";
  readonly value: T;
  readonly status: number;
}

export interface HttpResult {
  readonly [responseKind]: "http";
  readonly value: AddonResponse;
}

/** Return a JSON value even if the object contains only HTTP response fields. */
export function json<T>(value: T, status = 200): JsonResult<T> {
  return { [responseKind]: "json", value, status };
}

/** Return custom HTTP headers, status or a raw body. */
export function httpResponse(value: AddonResponse): HttpResult {
  return { [responseKind]: "http", value };
}

function legacyResponse(value: object): value is AddonResponse {
  const keys = Object.keys(value);
  if (!keys.length || keys.some((key) => key !== "status" && key !== "headers" && key !== "body"))
    return false;
  const { status, headers, body } = value as Record<string, unknown>;
  return (
    (status === undefined ||
      (typeof status === "number" && Number.isInteger(status) && status >= 100 && status <= 599)) &&
    (headers === undefined ||
      (headers !== null &&
        typeof headers === "object" &&
        !Array.isArray(headers) &&
        Object.values(headers).every(
          (entry) =>
            typeof entry === "string" ||
            (Array.isArray(entry) && entry.every((value) => typeof value === "string")),
        ))) &&
    (body === undefined || typeof body === "string" || typeof body === "object")
  );
}

function jsonBody(value: unknown, status = 200): AddonResponse {
  return value !== null && typeof value === "object"
    ? createClockifyJsonResponse(value, { status })
    : { ...createClockifyJsonResponse(null, { status }), body: JSON.stringify(value) };
}

export async function response(
  result: Result,
  format: "default" | "json" = "default",
): Promise<AddonResponse> {
  const value = await result;
  if (value === undefined) return { status: 204 };
  if (value instanceof Response) {
    return {
      status: value.status,
      headers: Object.fromEntries(value.headers),
      body: value.body ? new Uint8Array(await value.arrayBuffer()) : undefined,
    };
  }
  if (typeof value === "string" && format === "default")
    return {
      status: 200,
      body: value,
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
    };
  if (value !== null && typeof value === "object") {
    if (responseKind in value) {
      const tagged = value as JsonResult<unknown> | HttpResult;
      return tagged[responseKind] === "http" ? tagged.value : jsonBody(tagged.value, tagged.status);
    }
    if (format === "default" && legacyResponse(value)) return value;
  }
  return jsonBody(value);
}
