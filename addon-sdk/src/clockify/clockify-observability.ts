import { redactAddonRequest, type AddonErrorContext } from "../shared/addon";
import { AddonStartError } from "../define/common";
import { HttpError } from "../define/responses";
import { AddonStorageError } from "../shared/errors";
import { readFirstOf } from "../shared/unnamed-record";
import type { AddonMiddleware } from "../shared/handler";
import { requestId } from "../shared/request-id";
import { hasAsciiControl } from "../shared/path";
import type { AddonRequest } from "../shared/request";
import { ClockifyScope } from "./generated/v1_6";

const REQUEST_ID = "request-id";
const VALID_ID = /^[A-Za-z0-9._-]{1,128}$/;

export interface ClockifyRequestIdOptions {
  /** Accept a single valid Request-Id from a trusted upstream proxy. */
  readonly trustIncoming?: boolean;
}

function removeRequestId(headers: Record<string, unknown>): unknown {
  let value: unknown;
  let count = 0;
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() !== REQUEST_ID) continue;
    value = headers[key];
    delete headers[key];
    count++;
  }
  return count === 1 ? value : undefined;
}

/** Assign one request ID to the downstream request and its response. */
export function createClockifyRequestIdMiddleware({
  trustIncoming = false,
}: ClockifyRequestIdOptions = {}): AddonMiddleware {
  const issue = (incoming: unknown) =>
    trustIncoming === true && typeof incoming === "string" && VALID_ID.test(incoming)
      ? incoming
      : crypto.randomUUID();
  const middleware: AddonMiddleware = async (
    request: AddonRequest & { readonly [requestId]?: string },
    next,
  ) => {
    const headers = { ...request.headers };
    const incoming = removeRequestId(headers);
    const id = request[requestId] ?? issue(incoming);
    headers[REQUEST_ID] = id;
    const response = await next({ ...request, headers });
    const outgoing = { ...response.headers };
    removeRequestId(outgoing);
    outgoing["Request-Id"] = id;
    return { ...response, headers: outgoing };
  };
  return Object.assign(middleware, { [requestId]: issue });
}

const MAX_ERRORS = 32;
const MAX_DEPTH = 8;
const MAX_TEXT = 256;
const REDACTED = "[redacted]";
const SENSITIVE =
  /token|signature|auth|bearer|basic\s|password|cookie|secret|api[-_ ]?key|private[-_ ]?key|claim|rawResponse|\b(?:key|jwt|sig)\b|[?#@]|eyJ[\w-]+\.[\w-]+\.|[\w-]{40,}/i;
/**
 * What a service names in its answer, such as `token_revoked`, at the end of a text. The operator needs it, and it is no
 * secret. Before the end it can be the name of a field, with a secret after it.
 */
const ERROR_CODE =
  /(?<![\w-])(?![\w-]{40})(?:[a-z]+(?:_[a-z]+)+|[A-Z]+(?:_[A-Z]+)+)(?=[.!"')\]}]*$)/;
/** An address outside Clockify, below its host. A chat webhook and a private calendar have their secret in the path. */
const ADDRESS_PATH = /\b(https?:\/\/(?![\w.-]+\.clockify\.me\/)[\w.:[\]-]+)\/[^\s"'<>`]+/gi;
/** The errors that this module made. A second look would hide a route with the names of its query. */
const copies = new WeakSet<object>();

function data(value: object, key: PropertyKey): unknown {
  return Object.getOwnPropertyDescriptor(value, key)?.value;
}

function safeText(value: unknown): string {
  if (typeof value !== "string" || value.length > MAX_TEXT || hasAsciiControl(value))
    return REDACTED;
  const text = value.replace(ADDRESS_PATH, "$1/…");
  return SENSITIVE.test(text.replace(ERROR_CODE, "")) ? REDACTED : text;
}

function errorRequest(error: object): Pick<AddonRequest, "method" | "path"> | undefined {
  const request = data(error, "request");
  if (!request || typeof request !== "object") return;
  const { method, path } = redactAddonRequest({
    method: data(request, "method") as string,
    path: data(request, "path") as string,
    headers: {},
  });
  return { method: safeText(method), path: safeText(path) };
}

function errorList(error: object): unknown {
  const errors = data(error, "errors");
  if (errors !== undefined) return errors;
  const key = Object.getOwnPropertySymbols(error).find((symbol) => symbol.description === "errors");
  return key && data(error, key);
}

const ROUTE_WORD = /^(?:v\d{1,2}|[a-z][a-z-]{0,40})$/i;

/**
 * The Clockify route that answered, without values: path segments other than plain route words (IDs) become `{}`,
 * and the query keeps its parameter names only. The local emulator also marks a request it has no recorded answer for.
 */
function clockifyRoute(response: unknown): string {
  if (!response || typeof response !== "object") return "";
  const url = data(response, "url");
  let parsed: URL;
  try {
    parsed = new URL(typeof url === "string" ? url : "");
  } catch {
    return "";
  }
  const path = parsed.pathname
    .split("/")
    .map((part) => (part === "" || ROUTE_WORD.test(part) ? part : "{}"))
    .join("/");
  const names = [...new Set(parsed.searchParams.keys())].filter((name) => ROUTE_WORD.test(name));
  const headers = data(response, "headers");
  const unknown =
    headers instanceof Headers && headers.get("x-clockify-emulator") === "unknown"
      ? " The Clockify emulator has no recorded answer for this request: try other parameters or another operation."
      : "";
  return ": " + path + (names.length ? "?" + names.join("&") : "") + "." + unknown;
}

/**
 * The method and path template that a newer Clockify SDK puts on an error, such as `GET /workspaces/{workspaceId}/tags`.
 * A timeout or a lost connection has no answer with an address.
 */
function clockifyCall(request: unknown): string {
  if (!request || typeof request !== "object") return "";
  const { method, path } = { method: data(request, "method"), path: data(request, "path") };
  return typeof method === "string" &&
    /^[A-Z]{3,7}$/.test(method) &&
    typeof path === "string" &&
    /^(?:\/(?:v\d{1,2}|[a-z][a-z-]{0,40}|\{\w{1,40}\}))+$/i.test(path)
    ? `: ${method} ${path}.`
    : "";
}

/** The scope that Clockify's answer says the add-on lacks. Nothing but the name of a known scope leaves that text. */
function missingScope(body: unknown): string {
  const text = body && typeof body === "object" ? data(body, "message") : body;
  const [, scope] = (typeof text === "string" && /does not have permission (\w+)/.exec(text)) || [];
  return scope && Object.hasOwn(ClockifyScope, scope)
    ? ` The add-on lacks the scope ${scope}.`
    : "";
}

/** The mark that the Clockify SDK puts on its API errors, whose names do not all say Clockify. */
const SDK_ERROR = Symbol.for("@apet97/clockify115-sdk.errors.ClockifyApiError");
const CLOCKIFY_ADDRESS = /^https:\/\/(?:[\w-]+\.)*clockify\.me\//;

/** Whether an answer of Clockify made this error. Another service or the add-on can throw an error with a status too. */
function fromClockify(error: object): boolean {
  const name = data(error, "name");
  const response = data(error, "rawResponse");
  const url = response && typeof response === "object" ? data(response, "url") : undefined;
  return (
    (typeof name === "string" && /Clockify|AddonToken/.test(name)) ||
    (error as { readonly [SDK_ERROR]?: unknown })[SDK_ERROR] === true ||
    (typeof url === "string" && CLOCKIFY_ADDRESS.test(url)) ||
    missingScope(data(error, "body")) !== ""
  );
}

export interface RedactedClockifyError extends Error {
  readonly cause?: RedactedClockifyError;
  readonly errors?: readonly RedactedClockifyError[];
  readonly request?: Pick<AddonRequest, "method" | "path">;
}

function logError(
  message: string,
  cause?: RedactedClockifyError,
  errors?: RedactedClockifyError[],
  request?: RedactedClockifyError["request"],
  type: new (message: string) => Error = Error,
): RedactedClockifyError {
  const result = errors ? new AggregateError(errors, message) : new type(message);
  delete result.stack;
  copies.add(result);
  return Object.assign(result, { cause, request });
}

/** Copy bounded error chains without provider text, headers, payloads, or original stacks. */
export function redactClockifyError(error: unknown): RedactedClockifyError {
  const seen = new WeakSet<object>();
  let remaining = MAX_ERRORS;
  /** `service` is whose failure this error is part of. Nothing of its text may show then. */
  function copy(
    value: unknown,
    depth: number,
    service?: "Clockify" | "other",
  ): RedactedClockifyError {
    if (copies.has(value as object)) return value as RedactedClockifyError;
    remaining--;
    if (!value || typeof value !== "object" || seen.has(value) || depth >= MAX_DEPTH) {
      return logError(REDACTED);
    }
    seen.add(value);
    const status = data(value, "statusCode") ?? data(value, "status");
    const own = [AddonStorageError, AddonStartError].find((kind) => value instanceof kind);
    const answers = value instanceof HttpError;
    if (fromClockify(value)) service = "Clockify";
    else if (
      (status !== undefined && !answers) ||
      ["rawResponse", "body", "headers", "token", "claims"].some((key) => Object.hasOwn(value, key))
    )
      service ??= "other";
    const errors = errorList(value);
    const text = data(value, "message");
    const message = service
      ? (service !== "Clockify"
          ? "A request failed"
          : data(value, "name") === "ClockifyApiTimeoutError"
            ? "Clockify request timed out"
            : "Clockify request failed") +
        (typeof status === "number" && Number.isInteger(status) && status >= 100 && status < 600
          ? " (HTTP " + status + ")"
          : "") +
        ((service === "Clockify" &&
          (clockifyRoute(data(value, "rawResponse")) || clockifyCall(data(value, "request")))) ||
          ".") +
        missingScope(data(value, "body")) +
        readFirstOf(value, status)
      : own
        ? (value as Error).message
        : !text && Array.isArray(errors)
          ? "Several errors"
          : safeText(text);
    const cause = data(value, "cause");
    const parent =
      cause !== undefined && remaining > 0 ? copy(cause, depth + 1, service) : undefined;
    const request = errorRequest(value);
    if (Array.isArray(errors)) {
      const children: RedactedClockifyError[] = [];
      for (let index = 0; index < errors.length && remaining > 0; index++) {
        children.push(copy(data(errors, index), depth + 1, service));
      }
      return logError(message, parent, children, request);
    }
    return logError(message, parent, undefined, request, service ? undefined : own);
  }

  try {
    return copy(error, 0);
  } catch {
    return logError(REDACTED);
  }
}

/** Each message in the cause chain, and in brackets those of the errors that one error collects. */
function chainText(error: RedactedClockifyError): string {
  const messages: string[] = [];
  let current: RedactedClockifyError | undefined = error;
  for (; current; current = current.cause)
    messages.push(
      current.message +
        (current.errors?.length ? ` [${current.errors.map(chainText).join("; ")}]` : ""),
    );
  return messages.join(" Caused by: ");
}

/** Format an add-on failure as one redacted line: its source, the job, the workspace, the request method and path, and each message in its cause chain and error lists. */
export function formatAddonError(
  error: unknown,
  { source, request, job, workspaceId }: AddonErrorContext,
): string {
  const where =
    (job ? ` ${job}` : "") +
    (workspaceId ? ` in workspace ${workspaceId}` : "") +
    (request ? ` ${request.method} ${request.path}` : "");
  return `[clockify-addon] ${source}${where}: ${chainText(redactClockifyError(error))}`;
}

/** Write an add-on failure to stderr as one redacted line. The runtime uses it when the application passes no onError. */
export function logAddonError(error: unknown, context: AddonErrorContext): void {
  console.error(formatAddonError(error, context));
}
