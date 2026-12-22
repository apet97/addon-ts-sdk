import { classifyClockifyFailure, isClockifyNotFound } from "../clockify115/failures";
import { inputRefusalOf } from "../clockify115/input-refusal";
import { addon } from "../generated/behavior-policy";
import { reportAddonError, type AddonErrorReporter } from "../shared/addon";
import { assertNever } from "../shared/assert-never";
import { findCause } from "../shared/cause";
import type { AddonRequest } from "../shared/request";
import type { AddonResponse } from "../shared/response";
import { renderComponentDocument, type ComponentDocument } from "../ui/component";
import { InstallationRemoved } from "./context";
import { response, json } from "./responses";
import { once } from "../shared/once";

const loadErrors = /* @__PURE__ */ once(() =>
  import("@apet97/clockify115-sdk/errors").catch(() => undefined),
);

/** The wait that a reply asks for when Clockify named none. */
const RETRY_AFTER_SECONDS = Math.ceil(addon.hintCap / 1000);
const REQUEST_TIMEOUT = 408;
const SERVER_ERROR = 500;
const NOT_IMPLEMENTED = 501;

/** What one request has changed already, so that the same request would do it again. */
export interface SentWrites {
  /** The writes that Clockify can have applied. */
  count: number;
  /** Whether the handler started a job. */
  startedJob?: boolean;
}

/** Whose token the handler calls Clockify with, and for a page the document that shows the failure. */
export interface FailureReader {
  readonly token: "viewer" | "installation";
  readonly page?: Pick<
    ComponentDocument,
    "parentOrigin" | "title" | "theme" | "language" | "stylePath"
  >;
}

interface Answer {
  readonly status: number;
  readonly message: string;
  /** Set when the same request can succeed after this wait. */
  readonly retryAfter?: number;
}

/** The Clockify failure in the cause chain, so that an error that a handler wraps in its own is still recognized. */
async function clockifyFailure(error: unknown) {
  const sdk = await loadErrors();
  const found =
    sdk &&
    findCause(
      error,
      (value): value is Error =>
        value instanceof Error &&
        (sdk.classifyClockifyError(value) !== undefined ||
          value instanceof sdk.PartialOperationError ||
          (value as { kind?: unknown }).kind === "incomplete" ||
          value.name === "IncompleteResponseError"),
    );
  if (!found) return undefined;
  // A call outside `uses` and a lost job are not Clockify's failures: classification throws them.
  const failure = await classifyClockifyFailure(found).catch(() => undefined);
  return failure && { ...failure, status: sdk.classifyClockifyError(found)?.statusCode };
}

type Failure = NonNullable<Awaited<ReturnType<typeof clockifyFailure>>>;

/** Whether the same request can succeed later: a rate limit, a server error or no answer at all. */
function passes({ kind, status }: Failure): boolean {
  return (
    kind === "rate-limited" ||
    (kind === "unavailable" &&
      (status === undefined ||
        status === REQUEST_TIMEOUT ||
        (status >= SERVER_ERROR && status !== NOT_IMPLEMENTED)))
  );
}

/**
 * Whether the next request of the add-on fails too: Clockify does not answer now, or it does not take the token. A plain
 * HTTP 500 can be about one record only, so it is no outage.
 */
export async function isOutage(error: unknown): Promise<boolean> {
  const failure = await clockifyFailure(error);
  if (!failure || failure.status === SERVER_ERROR) return false;
  return failure.kind === "expired" || passes(failure);
}

const SAVED =
  "A part of the change can already be saved. Check it in Clockify before you try again.";
const STARTED =
  "The add-on already started its work for this request. Check the result before you try again.";

/** What a person must check before the same request, empty when the request changed nothing. */
const changed = ({ count, startedJob }: SentWrites) =>
  [...(count > 0 ? [SAVED] : []), ...(startedJob ? [STARTED] : [])].join(" ");

/** Clockify's messages end with or without a full stop. */
const sentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);

/** What a person reads about a failure that the same request meets again. */
function refusal(failure: Failure, token: FailureReader["token"]): Answer {
  switch (failure.kind) {
    case "expired":
      return token === "viewer"
        ? { status: 401, message: "Your session expired. Open the page again." }
        : {
            status: 403,
            message:
              "Clockify refused the add-on's access to this workspace. Ask a workspace admin to install the add-on again.",
          };
    case "restricted":
      return {
        status: 403,
        message: "Clockify does not let an add-on do this. Tell the add-on developer.",
      };
    case "forbidden":
      return {
        status: 403,
        message:
          failure.reason === "plan"
            ? "The Clockify plan of this workspace does not include this. Ask the workspace owner."
            : `Clockify does not give ${token === "viewer" ? "you" : "the add-on"} access to this. Ask a workspace admin.`,
      };
    case "incomplete":
      return {
        status: 500,
        message:
          "Clockify's answer was not complete, so the add-on did not use it. Tell the add-on developer.",
      };
    case "rate-limited":
    case "unavailable":
      return {
        status: 500,
        message: "Clockify refused a request of the add-on. Tell the add-on developer.",
      };
    default:
      return assertNever(failure);
  }
}

function answer(failure: Failure, repeatable: boolean, { token, page }: FailureReader): Answer {
  if (!passes(failure)) return refusal(failure, token);
  const limited = failure.kind === "rate-limited";
  const cause = limited
    ? "Clockify received too many requests."
    : "Clockify did not answer this request.";
  if (!repeatable) return { status: 500, message: cause };
  const asked = limited && failure.retryAfterMs;
  const retryAfter = asked ? Math.ceil(asked / 1000) : RETRY_AFTER_SECONDS;
  const unit = retryAfter === 1 ? "second" : "seconds";
  return {
    status: 503,
    message: `${cause} ${page ? "Reload this page" : "Try again"} in ${retryAfter} ${unit}.`,
    retryAfter,
  };
}

/**
 * Answer a Clockify failure that a page, view, action, link or feed handler lets through. An error that is not
 * Clockify's is thrown again.
 *
 * A failure that passes by itself answers 503 with `Retry-After`, so that a machine caller tries again. Every other
 * one answers a status without `Retry-After`: 400 with Clockify's message for a write that the client did not send,
 * because Clockify is known to refuse its input. After a write that Clockify can have applied, or a started job, every
 * reply says what to check, and none asks for the same request again. A page gets a document that says what happened,
 * every other caller `{ "error": … }`.
 */
export async function answerFailure(
  error: unknown,
  request: AddonRequest,
  reader: FailureReader,
  writes: SentWrites,
  onError: AddonErrorReporter,
): Promise<AddonResponse> {
  if (findCause(error, (value) => value instanceof InstallationRemoved)) throw error;
  let reply: Answer;
  const check = changed(writes);
  const refused = inputRefusalOf(error);
  if (refused !== undefined) {
    reply = { status: 400, message: refused };
  } else if (await isClockifyNotFound(error)) {
    reply = { status: 404, message: "Clockify has no record with that ID." };
  } else {
    const failure = await clockifyFailure(error);
    if (!failure) throw error;
    reportAddonError(onError, error, { source: "router", request });
    reply = answer(failure, !check, reader);
  }
  const { status, retryAfter } = reply;
  const message = check ? `${sentence(reply.message)} ${check}` : reply.message;
  const base = reader.page
    ? renderComponentDocument({ ...reader.page, body: message })
    : await response(json({ error: message }));
  return {
    ...base,
    status,
    headers: {
      ...base.headers,
      ...(retryAfter !== undefined && { "retry-after": String(retryAfter) }),
    },
  };
}
