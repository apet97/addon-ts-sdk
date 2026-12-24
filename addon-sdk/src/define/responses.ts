import {
  createClockifyHtmlResponse,
  createClockifyJsonResponse,
} from "../clockify/clockify-security";
import { assertNever } from "../shared/assert-never";
import type { AddonResponse } from "../shared/response";
import { brandClass } from "../shared/brand";

export type HandlerResult =
  AddonResponse | Response | object | string | number | boolean | null | void;
/** What a component, settings page, link page, lifecycle or webhook handler returns: text, `Html`, `json(value)`, `httpResponse(response)`, a Fetch `Response`, or nothing for HTTP 204. */
export type HandlerResponse = string | Html | HttpResult | JsonResult<unknown> | Response | void;
export type Result<T = HandlerResult> = T | Promise<T>;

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

/** Markup from the html template of the UI blocks. A handler can return it as an HTML response. */
export interface Html {
  readonly [responseKind]: "html";
  readonly value: string;
}

/** The one escape hatch: use trusted markup as it is, without escaping. Never pass user data. */
export function unsafeHtml(markup: string): Html {
  return { [responseKind]: "html", value: markup };
}

export function isHtml(value: unknown): value is Html {
  return (
    typeof value === "object" && value !== null && (value as Partial<Html>)[responseKind] === "html"
  );
}

/** Return a JSON value even if the object contains only HTTP response fields. */
export function json<T>(value: T, status = 200): JsonResult<T> {
  return { [responseKind]: "json", value, status };
}

/**
 * Throw from a view, action or link handler to answer with an HTTP error: `{ "error": message }` as
 * JSON with this status, such as `throw new HttpError(404, "No such sweep.")`.
 */
export class HttpError extends Error {
  static {
    brandClass(this, "HttpError");
  }

  override readonly name = "HttpError";

  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    if (!Number.isInteger(status) || status < 400 || status > 599)
      throw new RangeError("An HttpError status is an integer from 400 to 599.");
  }
}

/** Return custom HTTP headers, status or a raw body. */
export function httpResponse(value: AddonResponse): HttpResult {
  return { [responseKind]: "http", value };
}

function invalidField({ status, headers, body }: Record<string, unknown>): string | undefined {
  if (
    status !== undefined &&
    !(typeof status === "number" && Number.isInteger(status) && status >= 100 && status <= 599)
  )
    return "its status is not an integer from 100 to 599";
  if (headers !== undefined) {
    if (headers === null || typeof headers !== "object" || Array.isArray(headers))
      return "its header list is not an object";
    for (const [name, entry] of Object.entries(headers))
      if (
        typeof entry !== "string" &&
        !(Array.isArray(entry) && entry.every((value) => typeof value === "string"))
      )
        return `its ${JSON.stringify(name)} header is not a string or an array of strings`;
  }
  if (body !== undefined && typeof body !== "string" && typeof body !== "object")
    return "its content is not a string or an object";
  return undefined;
}

function untaggedResponse(value: object): value is AddonResponse {
  const keys = Object.keys(value);
  if (!keys.length || keys.some((key) => key !== "status" && key !== "headers" && key !== "body"))
    return false;
  const problem = invalidField(value as Record<string, unknown>);
  if (problem)
    throw new TypeError(
      `The handler returned only HTTP response fields, but ${problem}. Fix it, or return json(value) to send the object as JSON.`,
    );
  return true;
}

function jsonBody(value: unknown, status = 200): AddonResponse {
  return value !== null && typeof value === "object"
    ? createClockifyJsonResponse(value, { status })
    : { ...createClockifyJsonResponse(null, { status }), body: JSON.stringify(value) };
}

/** `parentOrigin` is the Clockify origin that may frame an `Html` result. Without it, no page may. */
export async function response(
  result: Result,
  format: "default" | "json" = "default",
  parentOrigin?: string,
): Promise<AddonResponse> {
  const value = await result;
  if (value === undefined) return { status: 204 };
  if (value instanceof Response) {
    // Each cookie is an entry of its own with the same name.
    const cookies = value.headers.getSetCookie();
    return {
      status: value.status,
      headers: {
        ...Object.fromEntries(value.headers),
        ...(cookies.length > 0 && { "set-cookie": cookies }),
      },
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
      const tagged = value as JsonResult<unknown> | HttpResult | Html;
      switch (tagged[responseKind]) {
        case "http":
          return tagged.value;
        case "json":
          return jsonBody(tagged.value, tagged.status);
        case "html":
          return createClockifyHtmlResponse(tagged.value, {
            ...(parentOrigin && { frameAncestors: [parentOrigin] }),
          });
        default:
          return assertNever(tagged);
      }
    }
    if (format === "default" && untaggedResponse(value)) return value;
  }
  return jsonBody(value);
}
