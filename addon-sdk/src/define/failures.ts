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
import type { RequestTime } from "./request-time";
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
  /** Those of them that Clockify answered with success. The others got no clear answer. */
  saved: number;
  /** Whether the handler started a job. */
  startedJob?: boolean;
}

/** Whose token the handler calls Clockify with, and for a page the document that shows the failure. */
export interface FailureReader {
  readonly token: "viewer" | "installation";
  readonly page?: Pick<ComponentDocument, "parentOrigin" | "title" | "theme" | "stylePath">;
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

const changes = (count: number) => (count === 1 ? "1 change" : `${count} changes`);
const seconds = (count: number) => (count === 1 ? "1 second" : `${count} seconds`);

/**
 * What the request did already, and what a person must check before the same request. Empty when it changed nothing.
 * `wait` is the time in seconds after which Clockify takes requests again, when it said so.
 */
function done({ count, saved, startedJob }: SentWrites, wait?: number): string {
  const unclear = count - saved;
  const texts = [
    ...(saved
      ? [`${changes(saved)} ${saved === 1 ? "is" : "are"} already saved in Clockify.`]
      : []),
    ...(unclear
      ? [
          `${changes(unclear)} got no clear answer and can be saved${saved ? " too" : ""}, so the add-on did not send ${unclear === 1 ? "it" : "them"} again.`,
        ]
      : []),
    ...(startedJob ? ["The add-on already started its work for this request."] : []),
  ];
  if (!texts.length) return "";
  const later = wait === undefined ? "" : `, in ${seconds(wait)} or later`;
  return `${texts.join(" ")} Check ${count ? "Clockify" : "the result"} before you try again${later}.`;
}

/** Clockify's messages end with or without a full stop. */
const sentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);

/** Why Clockify refuses what is not about the access of the person or of the add-on. */
const REFUSED = {
  plan: "The Clockify plan of this workspace does not include this. Ask the workspace owner.",
  approved:
    "This time is approved, so Clockify lets nobody change it. The approver must withdraw the approval first.",
  locked:
    "This date is locked in Clockify. Ask a workspace admin to make the change or to move the lock date.",
};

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
          failure.reason && failure.reason !== "permission"
            ? REFUSED[failure.reason]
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

/** The wait in seconds that a rate limit asked for. */
const asked = (failure: Failure) =>
  failure.kind === "rate-limited" && failure.retryAfterMs
    ? Math.ceil(failure.retryAfterMs / 1000)
    : undefined;

function answer(failure: Failure, repeatable: boolean, { token, page }: FailureReader): Answer {
  if (!passes(failure)) return refusal(failure, token);
  const cause =
    failure.kind === "rate-limited"
      ? "Clockify received too many requests."
      : "Clockify did not answer this request.";
  if (!repeatable) return { status: 500, message: cause };
  const retryAfter = asked(failure) ?? RETRY_AFTER_SECONDS;
  return {
    status: 503,
    message: `${cause} ${page ? "Reload this page" : "Try again"} in ${seconds(retryAfter)}.`,
    retryAfter,
  };
}

/** The document that a person who opens a page sees in Clockify's frame when the page cannot show. */
export const failedPage = (
  page: NonNullable<FailureReader["page"]>,
  status: number,
  body: string,
): AddonResponse => ({ ...renderComponentDocument({ ...page, body }), status });

/**
 * Answer a Clockify failure that a page, view, action, link or feed handler lets through. An error that is not
 * Clockify's is thrown again, with two exceptions: a page, where a person would read "Internal Server Error", and a
 * request that changed something already, because its answer must say so.
 *
 * A failure that passes by itself answers 503 with `Retry-After`, so that a machine caller tries again. Every other
 * one answers a status without `Retry-After`: 400 with Clockify's message for a write that the client did not send,
 * because Clockify is known to refuse its input. After a write that Clockify can have applied, or a started job, every
 * reply says how much is saved and what to check, and none asks for the same request again. A page gets a document that
 * says what happened, every other caller `{ "error": … }`.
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
  let check = done(writes);
  const refused = inputRefusalOf(error);
  if (refused !== undefined) {
    reply = { status: 400, message: refused };
  } else if (await isClockifyNotFound(error)) {
    reply = { status: 404, message: "Clockify has no record with that ID." };
  } else {
    const failure = await clockifyFailure(error);
    if (!failure && !reader.page && !check) throw error;
    reportAddonError(onError, error, { source: "router", request });
    reply = failure
      ? answer(failure, !check, reader)
      : {
          status: SERVER_ERROR,
          message: reader.page
            ? "The add-on could not show this page. Open it again later. If it fails again, tell the add-on developer."
            : "The add-on failed before it finished.",
        };
    check = done(writes, failure && asked(failure));
  }
  const { status, retryAfter } = reply;
  const message = check ? `${sentence(reply.message)} ${check}` : reply.message;
  const base = reader.page
    ? failedPage(reader.page, status, message)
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

/** Where the work of an event belongs that does not fit into its time. */
const JOB =
  "Let it start a job with ctx.jobs.start, and send each write there with writeOnce, which waits and sends it again.";

/**
 * Run the handler of an event that Clockify sends. When its work did not fit into the `time`, the report says where it
 * belongs. A rate limit is no such reason for a webhook, because Clockify sends the event again.
 */
export async function inTime(
  event: string,
  time: RequestTime | undefined,
  run: () => Promise<AddonResponse>,
  report: (error: Error) => void,
  writes?: Pick<SentWrites, "count">,
): Promise<AddonResponse> {
  const started = performance.now();
  const problem = (failed: boolean) => {
    if (failed && time?.limited && time.waiting === "lifecycle") {
      const sent = writes?.count ? `, and ${writes.count} of its changes can be saved` : "";
      return `The handler of ${event} failed after Clockify limited the rate${sent}. ${JOB}`;
    }
    // A delivery that waited for others about its record runs in their request, so only its own work counts here.
    if (time && performance.now() - started > time.ms)
      return `The handler of ${event} took longer than the ${time.ms / 1000} s that it has for its answer. ${JOB}`;
    return undefined;
  };
  let result: AddonResponse;
  try {
    result = await run();
  } catch (error) {
    const text = problem(true);
    if (!text || findCause(error, (value) => value instanceof InstallationRemoved)) throw error;
    throw new Error(text, { cause: error });
  }
  const text = problem((result.status ?? 200) >= SERVER_ERROR);
  if (text) report(new Error(text));
  return result;
}
