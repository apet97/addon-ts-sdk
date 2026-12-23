import { markAdvanced, type FencedAtomic } from "../jobs/fence";
import { reportAddonError, type AddonErrorReporter } from "../shared/addon";
import { assertNever } from "../shared/assert-never";
import {
  firstRow,
  sql,
  sqlInt,
  sqlOptionalText,
  sqlText,
  type SqlDatabase,
  type SqlRow,
} from "../stores/sql";
import { AddonDefinitionError } from "./common";
import { OutsideAddressError, type OpenedOutside, type OutsideTarget } from "./outside";
import { once } from "../shared/once";

const loadBoundedFetch = /* @__PURE__ */ once(
  () => import("@apet97/clockify115-sdk/bounded-fetch"),
);

/**
 * What the add-on does with a message when the receiver's answer is lost: a 5xx, a broken connection or no answer.
 * `send-again`: send the same message again, so the receiver may get it twice. `leave`: do not send it again, so it
 * may be lost. The spec records the choice as the decision `delivery.lostAnswer`.
 */
export type LostAnswer = "send-again" | "leave";

/**
 * What a 2xx answer means: the service took the message, it refused this message for good, or it does not have the
 * message and can take it later, when its fault is over or a person corrected the credentials. The reason becomes the
 * `reason` of the result.
 */
export type DeliveryAnswer = "accepted" | { readonly refused: string } | { readonly later: string };

/** One message to a service outside Clockify. */
export interface DeliveryMessage {
  /**
   * The ID of the message: 1 to 200 visible ASCII characters, the same in every call for this message. Each send
   * carries it in the `idempotency-key` header, so a receiver can drop a repeat. The same ID for another service is
   * another message.
   */
  readonly id: string;
  /**
   * Where to send it, as in `ctx.outside.<id>.fetch()`: the address that a person typed, or a path that continues the
   * declared address (`""` is the address itself). Read a typed address again for each call, so that a corrected one counts.
   */
  readonly to: string;
  /**
   * The body, sent as JSON of at most 1 MiB: a larger message is `refused`. The first call stores its exact text, and
   * each send posts that text, whatever a later call gives.
   */
  readonly body: object;
  /** More request headers, such as `authorization`. */
  readonly headers?: Readonly<Record<string, string>>;
  /** Sign each send: `header` carries `t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">`. */
  readonly sign?: { readonly header: string; readonly secret: string };
  /**
   * Where the service tells whether it has the message, written as `to`. It must answer 200 when it has the message, and
   * 404 when it never accepted it and will not accept it later. After a lost answer the add-on asks there before it
   * decides anything. When the address of `to` changed since the send, the add-on does not ask: another receiver cannot
   * say what the first one has.
   */
  readonly readBack?: string;
  /**
   * What a 2xx answer means, from its parsed JSON body. Give it for a service that answers 200 for a failure too and
   * names the failure in the body, as the Slack Web API does with `"ok": false`. Without it, each 2xx answer counts as
   * `delivered`. `refused` ends the message. `later` lets a later run send it again, up to `maxSends`. When the body does
   * not tell whether the service has the message, throw: the message is then `unknown`, and `onError` gets the error.
   * It is `unknown` too when the body breaks off, is not JSON or has more than 1 MiB.
   */
  readonly readAnswer?: (body: unknown) => DeliveryAnswer;
  /** The most sends to one address. 10 when omitted. */
  readonly maxSends?: number;
  /**
   * A person's decision to try a message again: a higher number than before. It starts over a message that the
   * receiver does not have, with the body of this call. With `send-again` it also starts over a message that may have
   * arrived, with the stored body. It never repeats a delivered message. A lost answer that the spec leaves needs
   * `notReceived` too.
   * It also ends the wait that the receiver asked for when it got this message, with a 429 for example, because the
   * person can know that the receiver answers again. If it does not, its next answer starts a new wait.
   */
  readonly attempt?: number;
  /**
   * A person looked at the receiver and says that it does not have the message. With a higher `attempt` than before, an
   * `unknown` message then goes out once more with its stored body and ID, also with `leave`. Never set it because of an
   * HTTP status such as 503: the receiver can have the message then. When the address has a `readBack`, the receiver
   * answers instead.
   */
  readonly notReceived?: boolean;
}

/** Where a message stands after a call of `ctx.deliver`. `sends` counts the sends to the present address. */
export type DeliveryResult =
  /** The receiver answered 2xx, or it has the message. Final. */
  | { readonly status: "delivered"; readonly sends: number }
  /**
   * The receiver refused this message for good, or it is too large to send. The receiver does not have it. Only a
   * higher `attempt` sends it again.
   */
  | { readonly status: "refused"; readonly reason: string; readonly sends: number }
  /**
   * Not delivered yet. Keep the message and call `ctx.deliver` for it in each later run: the call sends it when it is
   * due, or at once when its address changed. `until` is the time of the next send. `null` waits for a person: a typed
   * address is not allowed, the receiver refused a repeat, or the limit of sends is reached. Correct the address or
   * raise `attempt`.
   */
  | {
      readonly status: "waiting";
      readonly reason: string;
      readonly until: number | null;
      /** True after a lost answer, when the receiver may have the message already. */
      readonly mayHaveArrived: boolean;
      readonly sends: number;
    }
  /**
   * The receiver may have the message, and nobody knows: its answer was lost, or it answered 2xx and `readAnswer` could
   * not read that answer. With `leave`, and after a 2xx answer, the add-on does not send it again by itself. With
   * `readBack`, a later call asks the receiver again. `notReceived` sends it again after a person looked there.
   */
  | { readonly status: "unknown"; readonly reason: string; readonly sends: number };

/**
 * Bring one message to a service in `outside` of the spec, across job runs and restarts, with the checks of
 * `ctx.outside.<id>.fetch()`. Each call sends at most once and never waits: a message that has to wait stays stored, and
 * a later call for the same `id` sends it when it is due. After a 429 or an address that does not answer, other
 * messages to the same address wait too, so a receiver that hangs holds up a run once. When they may go again, a message
 * that waited goes before one that failed. A helper that gets `ctx.deliver` as a parameter names the services that it
 * sends to: `Deliver<"hook">`.
 */
export interface Deliver<Service extends string = string> {
  (service: Service, message: DeliveryMessage): Promise<DeliveryResult>;
}

export const DELIVERIES_TABLE_SQL = `CREATE TABLE IF NOT EXISTS clockify_addon_deliveries (
        workspace_id TEXT NOT NULL,
        addon_id TEXT NOT NULL,
        service TEXT NOT NULL,
        message_id TEXT NOT NULL,
        attempt INTEGER NOT NULL,
        address TEXT NOT NULL,
        body TEXT,
        state TEXT NOT NULL CHECK (state IN ('waiting', 'sending', 'delivered', 'refused', 'unknown')),
        sends INTEGER NOT NULL,
        may_have_arrived INTEGER NOT NULL,
        unread INTEGER NOT NULL DEFAULT 0,
        claim TEXT,
        reason TEXT,
        due_at BIGINT,
        hold_until BIGINT NOT NULL,
        tried_at BIGINT,
        updated_at BIGINT NOT NULL,
        PRIMARY KEY (workspace_id, addon_id, service, message_id),
        FOREIGN KEY (workspace_id, addon_id)
          REFERENCES clockify_installations(workspace_id, addon_id) ON DELETE CASCADE
      )`;

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
export const DEFAULT_MAX_SENDS = 10;
/** The time for one request. */
const REQUEST_DEADLINE_MS = 10_000;
/** A send without a recorded answer after this time belongs to a run that stopped. */
export const DELIVERY_CLAIM_MS = 60_000;
/** The first wait before a message is sent again. It doubles up to `MAX_RETRY_MS`. */
export const FIRST_RETRY_MS = 5 * MINUTE_MS;
const MAX_RETRY_MS = DAY_MS / 2;
/** The longest `Retry-After` that the add-on follows. */
const MAX_RETRY_AFTER_MS = 7 * DAY_MS;
/** The largest message, and the largest answer that `readAnswer` gets: an answer can repeat the message. */
const MAX_BODY_BYTES = 1_048_576;
const READS_OF_ROW = 5;
/** So many messages that rest are read in one query, the last ones first. */
const RESTING_MESSAGES = 5_000;
/** So many calls are stored in one query. D1 takes at most 100 parameters. */
const CALLS_IN_QUERY = 90;
const messageId = /^[\x21-\x7e]{1,200}$/;

/** Answers that speak about this message: the same message gets the same answer at this address. */
const REFUSES_MESSAGE = new Set([400, 409, 411, 412, 413, 415, 417, 422, 428, 431]);
/** Error codes of a request that never reached the receiver: no address, no connection or no valid certificate. */
const NEVER_CONNECTED =
  /^(?:ECONNREFUSED|ENOTFOUND|EAI_AGAIN|UND_ERR_CONNECT_TIMEOUT|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_\w+|CERT_\w+|ERR_TLS_CERT_ALTNAME_INVALID)$/;

type Outcome =
  | { readonly kind: "delivered" }
  | { readonly kind: "refused"; readonly reason: string }
  /** The receiver does not have this send, and the same text can go later. */
  | {
      readonly kind: "later";
      readonly reason: string;
      readonly wait?: number;
      readonly hold: boolean;
    }
  | {
      readonly kind: "lost";
      readonly reason: string;
      readonly wait?: number;
      readonly hold: boolean;
      /** A 2xx answer that nobody can read. The message is not sent again by itself, whatever the spec decided. */
      readonly unread?: boolean;
    };

interface Row {
  readonly state: "waiting" | "sending" | "delivered" | "refused" | "unknown";
  readonly address: string;
  readonly body: string | undefined;
  readonly sends: number;
  readonly mayHaveArrived: boolean;
  /** The last send got a 2xx answer that nobody could read. */
  readonly unread: boolean;
  readonly claim: string | null;
  readonly reason: string;
  readonly dueAt: number | null;
}

/** A message that was read with others, and the attempt that it stands for. */
interface Known {
  readonly attempt: number;
  readonly row: Row;
}

/** The state of a message that no run is sending. */
type Settled = Exclude<Row["state"], "sending">;

function rowOf(row: SqlRow): Row {
  return {
    state: sqlText(row.state, "state") as Row["state"],
    address: sqlText(row.address, "address"),
    body: sqlOptionalText(row.body, "body"),
    sends: sqlInt(row.sends, "sends"),
    mayHaveArrived: sqlInt(row.may_have_arrived, "may_have_arrived") === 1,
    unread: sqlInt(row.unread, "unread") === 1,
    claim: sqlOptionalText(row.claim, "claim") ?? null,
    reason: sqlOptionalText(row.reason, "reason") ?? "The message is not sent yet.",
    dueAt: row.due_at === null ? null : sqlInt(row.due_at, "due_at"),
  };
}

/** What a call of `ctx.deliver` answers about a message that no run is sending. */
function resultOf({
  state,
  reason,
  sends,
  dueAt,
  mayHaveArrived,
}: Pick<Row, "reason" | "sends" | "dueAt" | "mayHaveArrived"> & {
  readonly state: Settled;
}): DeliveryResult {
  switch (state) {
    case "delivered":
      return { status: state, sends };
    case "refused":
    case "unknown":
      return { status: state, reason, sends };
    case "waiting":
      return { status: state, reason, until: dueAt, mayHaveArrived, sends };
    default:
      return assertNever(state);
  }
}

const bytes = (value: string) => new TextEncoder().encode(value);
const hex = (buffer: ArrayBuffer) =>
  Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, "0")).join("");

async function signature(secret: string, body: string) {
  // The receiver compares this time with the real clock, not with the add-on's.
  const timestamp = Math.floor(Date.now() / 1000);
  const key = await crypto.subtle.importKey(
    "raw",
    bytes(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign("HMAC", key, bytes(`${timestamp}.${body}`));
  return `t=${timestamp},v1=${hex(mac)}`;
}

function neverConnected(error: unknown): boolean {
  for (let cause = error, depth = 0; cause instanceof Error && depth < 4; depth++) {
    if ("code" in cause && typeof cause.code === "string" && NEVER_CONNECTED.test(cause.code))
      return true;
    if ("syscall" in cause && (cause.syscall === "connect" || cause.syscall === "getaddrinfo"))
      return true;
    if (cause instanceof AggregateError && cause.errors.length)
      return cause.errors.every((item) => neverConnected(item));
    cause = cause.cause;
  }
  return false;
}

const timedOut = (error: unknown) => error instanceof Error && /timeout/i.test(error.name);

/** The outcome of a 2xx answer when nobody can read what it says. */
const unreadable = (status: number, why: string, hold = false): Outcome => ({
  kind: "lost",
  reason: `The receiver answered HTTP ${status}, but ${why}.`,
  hold,
  unread: true,
});

/** What the message's own function says about the body of a 2xx answer. */
type Judge = (body: unknown, status: number) => Outcome;

type Answer =
  | {
      readonly status: number;
      readonly wait: number | undefined;
      /** What the body of a 2xx answer says, when the message has a function that reads it. */
      readonly says: Outcome | undefined;
    }
  /** `sent` is false when the request did not leave the add-on. */
  | { readonly status: undefined; readonly error: unknown; readonly sent: boolean };

/** Send one request. The status decides, and only a `judge` gets the body of a 2xx answer. */
async function exchange(target: OutsideTarget, init: RequestInit, judge?: Judge): Promise<Answer> {
  const { parseRetryAfterMs, ResponseTooLargeError } = await loadBoundedFetch();
  let status: number | undefined;
  let retryAfter: string | null = null;
  let says: Outcome | undefined;
  let sent = false;
  try {
    const answer = await target.call(
      { ...init, signal: AbortSignal.timeout(REQUEST_DEADLINE_MS) },
      () => {
        sent = true;
      },
      judge && MAX_BODY_BYTES,
    );
    status = answer.status;
    retryAfter = answer.headers.get("retry-after");
    if (judge && answer.ok) says = judge(await answer.json(), status);
    else void answer.body?.cancel().catch(() => undefined);
  } catch (error) {
    // An answer with a status is an answer, also when its body is too large, breaks off or is not JSON.
    status ??=
      error instanceof Error && "statusCode" in error ? Number(error.statusCode) : Number.NaN;
    if (!(status >= 200)) return { status: undefined, error, sent };
    const problem =
      error instanceof SyntaxError
        ? "is not JSON"
        : error instanceof ResponseTooLargeError
          ? "is too large"
          : "did not arrive";
    says = judge && unreadable(status, `its body ${problem}`, timedOut(error));
  }
  const wait = parseRetryAfterMs(retryAfter);
  return {
    status,
    wait: wait === undefined ? undefined : Math.min(wait, MAX_RETRY_AFTER_MS),
    says,
  };
}

function classify(answer: Answer): Outcome {
  if (answer.status === undefined && answer.error instanceof OutsideAddressError)
    return { kind: "later", reason: answer.error.message, hold: false };
  if (answer.status === undefined)
    return !answer.sent || neverConnected(answer.error)
      ? { kind: "later", reason: "The receiver could not be reached.", hold: true }
      : {
          kind: "lost",
          reason: "The receiver did not answer.",
          // A dropped connection says nothing about the next message. A deadline does.
          hold: timedOut(answer.error),
        };
  const { status, wait } = answer;
  const reason = `The receiver answered HTTP ${status}.`;
  if (status >= 200 && status < 300) return answer.says ?? { kind: "delivered" };
  if (REFUSES_MESSAGE.has(status)) return { kind: "refused", reason };
  const asksToWait = status === 429 || wait !== undefined;
  // The rest below 500 is a redirect, or speaks about the time, the address or the credentials, as 429, 401 and 404 do.
  // A person can correct them, and an outage of the service can give such an answer too.
  return { kind: status < 500 ? "later" : "lost", reason, wait, hold: asksToWait };
}

/** Ask the message's own function what a 2xx answer means. It gets data from outside, so it can fail. */
function judged(
  readAnswer: NonNullable<DeliveryMessage["readAnswer"]>,
  onError?: AddonErrorReporter,
): Judge {
  return (body, status) => {
    try {
      const answer: unknown = readAnswer(body);
      if (answer === "accepted") return { kind: "delivered" };
      const { refused, later } = Object(answer) as { refused?: unknown; later?: unknown };
      if (typeof refused === "string") return { kind: "refused", reason: refused };
      if (typeof later === "string") return { kind: "later", reason: later, hold: false };
      throw new TypeError(
        'readAnswer must return "accepted", { refused: reason } or { later: reason }.',
      );
    } catch (error) {
      reportAddonError(onError, error, { source: "job" });
      return unreadable(status, "its answer does not tell whether it has the message");
    }
  };
}

function checkMessage({ id, headers, sign, attempt = 1, maxSends = 1 }: DeliveryMessage) {
  if (typeof id !== "string" || !messageId.test(id))
    throw new TypeError("Give the message an id of 1 to 200 visible ASCII characters.");
  if (!Number.isSafeInteger(attempt) || attempt < 0)
    throw new RangeError("attempt must be a whole number of at least 0.");
  if (!Number.isSafeInteger(maxSends) || maxSends < 1)
    throw new RangeError("maxSends must be a whole number of at least 1.");
  if (sign && (!sign.header || !sign.secret))
    throw new TypeError("sign needs a header and a secret.");
  // Refuse bad headers before anything is stored or claimed.
  return new Headers(headers);
}

/** What `ctx.deliver` needs from the add-on: the answer that its spec records, and its opened services. */
export interface DeliveryRules {
  readonly lostAnswer: LostAnswer | undefined;
  readonly target: OpenedOutside["target"];
}

/** `ctx.deliver` of one job run. A send starts only in a transaction that checks that the run owns its job. */
export function deliveries({
  db,
  now,
  workspaceId,
  addonId,
  atomic,
  lostAnswer,
  target,
  onError,
}: DeliveryRules & {
  readonly db: SqlDatabase;
  readonly now: () => number;
  readonly workspaceId: string;
  readonly addonId: string;
  readonly atomic: FencedAtomic;
  readonly onError: AddonErrorReporter | undefined;
}): {
  readonly deliver: Deliver;
  /** Store what the run leaves open about its calls, when it has ended. */
  end(): Promise<void>;
} {
  const scope = [workspaceId, addonId];
  const WHERE = "workspace_id = ? AND addon_id = ? AND service = ? AND message_id = ?";
  /** A person asks for the message again and nobody has it, so the body of the call takes the place of the stored one. */
  const anew = "attempt < ? AND may_have_arrived = 0";
  const SUMMARY =
    "message_id, attempt, state, address, NULL AS body, sends, may_have_arrived, unread, claim, reason, due_at";
  const knownOf = (rows: readonly SqlRow[]): ReadonlyMap<string, Known> =>
    new Map(
      rows.map((row) => [
        sqlText(row.message_id, "message_id"),
        { attempt: sqlInt(row.attempt, "attempt"), row: rowOf(row) },
      ]),
    );
  /** Read the messages of a service with one query, when a run meets the first one of their kind. */
  function readOnce(read: (service: string) => Promise<ReadonlyMap<string, Known>>) {
    const all = new Map<string, Promise<ReadonlyMap<string, Known>>>();
    return {
      async find(service: string, id: string) {
        return (await all.get(service))?.get(id);
      },
      async load(service: string) {
        let messages = all.get(service);
        if (!messages) {
          messages = read(service);
          all.set(service, messages);
          // After a read that failed, the next message tries again.
          messages.catch(() => all.delete(service));
        }
        await messages;
      },
    };
  }
  /**
   * The messages that rest: they ended or wait for a person, so no time moves them. D1 counts the queries of a run, and
   * these need none of their own.
   */
  const resting = readOnce(async (service) =>
    knownOf(
      await db.run(
        sql(
          `SELECT ${SUMMARY} FROM clockify_addon_deliveries
           WHERE workspace_id = ? AND addon_id = ? AND service = ? AND due_at IS NULL
           ORDER BY updated_at DESC LIMIT ?`,
          [...scope, service, RESTING_MESSAGES],
        ),
      ),
    ),
  );
  /** Until when the messages to an address wait, as this run saw it last. */
  const holds = new Map<string, number>();
  const holdOf = (address: string) => holds.get(address) ?? 0;
  /**
   * The messages that wait for a time, with `holds`. Without them a run that brings many messages to receivers that fail
   * uses up its queries before it comes to the others.
   */
  const waiting = readOnce(async (service) => {
    const [rows, held] = await db.atomic([
      sql(
        `SELECT ${SUMMARY} FROM clockify_addon_deliveries
         WHERE workspace_id = ? AND addon_id = ? AND service = ? AND state = 'waiting' AND due_at IS NOT NULL
         ORDER BY updated_at DESC LIMIT ?`,
        [...scope, service, RESTING_MESSAGES],
      ),
      sql(
        `SELECT address, MAX(hold_until) AS hold_until FROM clockify_addon_deliveries
         WHERE workspace_id = ? AND addon_id = ? AND hold_until > ? GROUP BY address`,
        [...scope, now()],
      ),
    ]);
    for (const row of held!)
      holds.set(sqlText(row.address, "address"), sqlInt(row.hold_until, "hold_until"));
    return knownOf(rows!);
  });
  /** The calls that `waiting` answered. `updated_at` must tell that a job still brings these messages: see `open`. */
  const called = new Map<string, Set<string>>();
  /** The statements that store these calls, which are then no longer open. */
  function takeCalls() {
    const statements = [...called].map(([service, ids]) =>
      sql(
        `UPDATE clockify_addon_deliveries SET updated_at = ?
         WHERE workspace_id = ? AND addon_id = ? AND service = ? AND state IN ('waiting', 'unknown')
           AND message_id IN (${[...ids].map(() => "?").join(", ")})`,
        [now(), ...scope, service, ...ids],
      ),
    );
    called.clear();
    return statements;
  }
  async function storeCalls() {
    const statements = takeCalls();
    if (statements.length) await db.atomic(statements);
  }
  async function noteCall(service: string, id: string) {
    const ids = called.get(service) ?? new Set();
    called.set(service, ids.add(id));
    if (ids.size === CALLS_IN_QUERY) await storeCalls();
  }

  async function deliver(service: string, message: DeliveryMessage): Promise<DeliveryResult> {
    if (!lostAnswer)
      throw new AddonDefinitionError(
        'ctx.deliver needs the answer to one question: after a lost answer, send a message again or not? Record the decision "delivery.lostAnswer" in addon.spec.json and run npm run regenerate.',
      );
    const custom = checkMessage(message);
    const { id, sign, attempt = 1, notReceived = false, readAnswer } = message;
    const receiver = target(service, message.to, true);
    const readBack =
      message.readBack === undefined ? undefined : target(service, message.readBack, false);
    const maxSends = message.maxSends ?? DEFAULT_MAX_SENDS;
    const content: unknown = message.body;
    if (typeof content !== "object" || content === null)
      throw new TypeError("Give the message a body that is an object or an array.");
    const text = JSON.stringify(content);
    const size = bytes(text).byteLength;
    // The data makes a message too large, not the code. An error here would end the run before the other messages.
    const first =
      size > MAX_BODY_BYTES
        ? {
            state: "refused",
            body: null,
            // Nothing moves it but a higher attempt.
            due: null,
            reason: `The message is too large: it has ${size} bytes, and the most is ${MAX_BODY_BYTES}.`,
          }
        : { state: "waiting", body: text, reason: null, due: now() };
    const key = [...scope, service, id];
    // The address can hold a token, as a Slack webhook URL does, so the table keeps only its digest.
    const address = hex(await crypto.subtle.digest("SHA-256", bytes(receiver.address)));

    /**
     * Store a new message, start over one that a person changed, and read it with the hold on its address. `behind` is
     * true when another message to the address is due, was tried less recently, and is still called for: since the last
     * call for this message, a call found it waiting. `updated_at` keeps the time of that call.
     */
    async function open() {
      const time = now();
      // The messages that this run called before this one count as called for.
      const calls = takeCalls();
      const answers = await atomic([
        ...calls,
        sql(
          `INSERT INTO clockify_addon_deliveries
            (workspace_id, addon_id, service, message_id, attempt, address, body, state, reason, sends, may_have_arrived, due_at, hold_until, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, 0, ?)
           ON CONFLICT (workspace_id, addon_id, service, message_id) DO NOTHING`,
          [...key, attempt, address, first.body, first.state, first.reason, first.due, time],
        ),
        // A body that may have arrived never changes. Another body is safe only when nobody has the message.
        // After a 2xx answer that nobody could read, only a person may repeat the message, and only if the spec allows
        // a repeat or the person says that the message did not arrive. The same word starts over a lost answer that the
        // spec leaves. The receiver answers first when it can be asked about the address that got the message.
        sql(
          `UPDATE clockify_addon_deliveries SET
             body = CASE WHEN ${anew} THEN ? ELSE body END, state = CASE WHEN ${anew} THEN ? ELSE 'waiting' END,
             reason = CASE WHEN ${anew} THEN ? ELSE NULL END,
             due_at = CASE WHEN ${anew} THEN CAST(? AS BIGINT) ELSE ? END,
             attempt = CASE WHEN attempt < ? THEN ? ELSE attempt END, address = ?, sends = 0,
             unread = 0, hold_until = 0, tried_at = NULL, updated_at = ?
           WHERE ${WHERE} AND ((address <> ? AND state = 'waiting') OR (attempt < ? AND (state IN ('waiting', 'refused')
             OR (state = 'unknown' AND (? = 1 OR (unread = 1 AND ? = 1)) AND address <> ?))))`,
          [
            ...[first.body, first.state, first.reason, first.due].flatMap((value) => [
              attempt,
              value,
            ]),
            ...[time, attempt, attempt, address, time, ...key],
            ...[address, attempt, notReceived ? 1 : 0, lostAnswer === "send-again" ? 1 : 0],
            readBack ? address : "",
          ],
        ),
        sql(`SELECT * FROM clockify_addon_deliveries WHERE ${WHERE}`, key),
        sql(
          "SELECT COALESCE(MAX(hold_until), 0) AS hold_until FROM clockify_addon_deliveries WHERE workspace_id = ? AND addon_id = ? AND address = ?",
          [...scope, address],
        ),
        sql(
          `SELECT other.message_id FROM clockify_addon_deliveries AS mine JOIN clockify_addon_deliveries AS other
             ON other.workspace_id = mine.workspace_id AND other.addon_id = mine.addon_id AND other.address = mine.address
           WHERE mine.workspace_id = ? AND mine.addon_id = ? AND mine.service = ? AND mine.message_id = ?
             AND other.state IN ('waiting', 'unknown') AND other.due_at <= ? AND other.updated_at >= mine.updated_at
             AND COALESCE(other.tried_at, 0) < COALESCE(mine.tried_at, 0) LIMIT 1`,
          [...key, time],
        ),
        sql(
          `UPDATE clockify_addon_deliveries SET updated_at = ? WHERE ${WHERE} AND state IN ('waiting', 'unknown')`,
          [time, ...key],
        ),
      ]);
      const results = answers.slice(calls.length);
      const hold = sqlInt(results[3]![0]!.hold_until, "hold_until");
      holds.set(address, hold);
      return { row: rowOf(results[2]![0]!), hold, behind: results[4]!.length > 0 };
    }

    /**
     * Record what one claim learned, and answer what the call answers. It does not check the job's ownership: the answer
     * to a send is a fact, and a run that lost its job must not lose it. Only the claim that made the send can record it.
     */
    async function settle(
      claim: string,
      next: {
        readonly state: Settled;
        readonly reason: string | null;
        readonly mayHaveArrived: boolean;
        readonly unread?: boolean;
        readonly dueAt?: number;
        readonly hold?: number;
      },
    ): Promise<DeliveryResult | undefined> {
      // Nobody needs the body of a message that ended, and it can name people.
      const keep = next.state === "waiting" || next.state === "unknown";
      const row = await firstRow(
        db,
        sql(
          `UPDATE clockify_addon_deliveries SET state = ?, reason = ?, may_have_arrived = ?, unread = ?, due_at = ?,
             hold_until = ?, claim = NULL, updated_at = ?${keep ? "" : ", body = NULL"}
           WHERE ${WHERE} AND state = 'sending' AND claim = ? RETURNING sends`,
          [
            next.state,
            next.reason,
            next.mayHaveArrived ? 1 : 0,
            next.unread ? 1 : 0,
            next.dueAt ?? null,
            next.hold ?? 0,
            now(),
            ...key,
            claim,
          ],
        ),
      );
      // Another run took the message over.
      if (!row) return;
      markAdvanced(atomic);
      const { state, reason, mayHaveArrived, dueAt = null } = next;
      // Nothing but a person moves it now. The people who type an address see that in the add-on; the owner does not.
      if (state === "waiting" && dueAt === null && !receiver.typed)
        reportAddonError(
          onError,
          new Error(
            `The message ${id} to ${service} was not delivered, and the add-on does not send it again by itself. ${reason} When the service works again, release it as docs/guides/deployment-and-operations.md says.`,
          ),
          { source: "job", workspaceId },
        );
      return resultOf({
        state,
        reason: reason ?? "",
        sends: sqlInt(row.sends, "sends"),
        mayHaveArrived,
        dueAt,
      });
    }

    /** Take the message for one step, in a transaction that checks the job. False when another run took it. */
    async function take(row: Row, claim: string, sending: boolean) {
      const time = now();
      const [taken] = await atomic([
        sql(
          `UPDATE clockify_addon_deliveries SET state = 'sending', claim = ?, due_at = ?, tried_at = ?, updated_at = ?,
             sends = sends + ${sending ? 1 : 0}, may_have_arrived = ${sending ? "may_have_arrived" : 1}
           WHERE ${WHERE} AND state = ? AND sends = ? AND claim IS NOT DISTINCT FROM ? RETURNING sends`,
          [claim, time + DELIVERY_CLAIM_MS, time, time, ...key, row.state, row.sends, row.claim],
        ),
      ]);
      return taken!.length > 0;
    }

    const backoff = (sends: number, wait = 0) =>
      Math.max(wait, Math.min(FIRST_RETRY_MS * 2 ** Math.max(0, sends - 1), MAX_RETRY_MS));
    const stopped = (reason: string, sends: number) =>
      `${reason} The add-on stopped after ${sends} ${sends === 1 ? "send" : "sends"}.`;

    const holdUntil = (outcome: Outcome) =>
      "hold" in outcome && outcome.hold ? now() + Math.max(outcome.wait ?? 0, FIRST_RETRY_MS) : 0;

    /**
     * After a lost answer: ask the receiver when it can be asked, then do what the spec decided. `canAsk` is false for
     * a message that went to another address. `askNow` is false while the messages to the address wait. After an
     * `unread` 2xx answer, only the receiver's word or a person makes the add-on send it again.
     */
    async function lost(
      claim: string,
      sends: number,
      {
        reason,
        wait,
        held = 0,
        unread = false,
      }: { reason: string; wait?: number; held?: number; unread?: boolean },
      { canAsk, askNow }: { canAsk: boolean; askNow: boolean },
    ) {
      let absent = false;
      let hold = held;
      if (readBack !== undefined && canAsk) {
        const answer = askNow
          ? await exchange(readBack, { method: "GET", headers: custom })
          : undefined;
        if (answer) hold = Math.max(held, holdUntil(classify(answer)));
        if (answer?.status === 200)
          return settle(claim, { state: "delivered", reason: null, mayHaveArrived: true, hold });
        absent = answer?.status === 404;
        // It cannot say: a repeat could be the second copy, so the next call asks again.
        if (!absent)
          return settle(claim, {
            state: "unknown",
            reason,
            mayHaveArrived: true,
            unread,
            dueAt: now(),
            hold,
          });
      }
      if (!absent && (unread || lostAnswer === "leave"))
        return settle(claim, { state: "unknown", reason, mayHaveArrived: true, unread, hold });
      if (lostAnswer === "leave")
        return settle(claim, {
          state: "refused",
          reason: `${reason} It does not have the message.`,
          mayHaveArrived: false,
          hold,
        });
      const last = sends >= maxSends;
      return settle(claim, {
        state: "waiting",
        reason: last ? stopped(reason, sends) : reason,
        mayHaveArrived: !absent,
        ...(!last && { dueAt: now() + backoff(sends, wait) }),
        hold,
      });
    }

    async function send(row: Row, claim: string) {
      const sends = row.sends + 1;
      const headers = new Headers(custom);
      headers.set("content-type", "application/json");
      headers.set("idempotency-key", id);
      if (sign) headers.set(sign.header, await signature(sign.secret, row.body!));
      if (!(await take(row, claim, true))) return;
      const outcome = classify(
        await exchange(
          receiver,
          { method: "POST", headers, body: row.body! },
          readAnswer && judged(readAnswer, onError),
        ),
      );
      const { mayHaveArrived } = row;
      switch (outcome.kind) {
        case "delivered":
          return settle(claim, { state: "delivered", reason: null, mayHaveArrived: true });
        case "refused":
          // An earlier send may have arrived, so this answer does not prove that the receiver lacks the message. The
          // same text gets the same answer, so only a person starts it over.
          return settle(claim, {
            state: !mayHaveArrived ? "refused" : lostAnswer === "leave" ? "unknown" : "waiting",
            reason: outcome.reason,
            mayHaveArrived,
          });
        case "later": {
          const wait = backoff(sends, outcome.wait);
          const last = sends >= maxSends;
          return settle(claim, {
            state: "waiting",
            reason: last ? stopped(outcome.reason, sends) : outcome.reason,
            mayHaveArrived,
            ...(!last && { dueAt: now() + wait }),
            hold: holdUntil(outcome),
          });
        }
        case "lost":
          return lost(
            claim,
            sends,
            { ...outcome, held: holdUntil(outcome) },
            { canAsk: true, askNow: true },
          );
        default:
          return assertNever(outcome);
      }
    }

    /** Whether this call can only answer that the message waits: no new attempt, no new address and not its time. */
    const waits = ({ attempt: stored, row }: Known) =>
      attempt <= stored && row.address === address && Math.max(row.dueAt!, holdOf(address)) > now();

    /** Whether this call changes nothing about a message that rests: no new attempt, address, question or decision. */
    function rests({ attempt: stored, row }: Known) {
      switch (row.state) {
        case "delivered":
          return true;
        case "refused":
          return attempt <= stored;
        case "waiting":
          return attempt <= stored && row.address === address;
        case "unknown":
          return attempt <= stored && !readBack && (row.unread || lostAnswer === "leave");
        case "sending":
          return false;
        default:
          return assertNever(row.state);
      }
    }

    const claim = crypto.randomUUID();
    let known = await resting.find(service, id);
    if (!known || !rests(known)) {
      known = await waiting.find(service, id);
      if (known && !waits(known)) known = undefined;
      if (known) await noteCall(service, id);
    }
    let found = known && { row: known.row, hold: holdOf(address), behind: false };
    let acted = false;
    for (let read = 0; read < READS_OF_ROW; read++) {
      const { row, hold, behind } = found ?? (await open());
      found = undefined;
      const { state, reason, sends, mayHaveArrived, unread } = row;
      const canAsk = readBack !== undefined && row.address === address;
      if (row.dueAt === null) await resting.load(service);
      else if (state === "waiting" && Math.max(row.dueAt, hold) > now())
        await waiting.load(service);
      let result: DeliveryResult | undefined;
      switch (state) {
        case "delivered":
        case "refused":
          return resultOf({ ...row, state });
        case "sending":
          if (row.dueAt! > now())
            return {
              status: "waiting",
              reason: "Another run sends the message.",
              until: row.dueAt,
              mayHaveArrived: true,
              sends,
            };
          if (await take(row, claim, false))
            result = await lost(
              claim,
              sends,
              { reason: "The add-on stopped during the send.", unread },
              { canAsk, askNow: hold <= now() },
            );
          break;
        case "unknown": {
          const settled = canAsk ? hold > now() || behind : unread || lostAnswer === "leave";
          if (acted || settled) return resultOf({ ...row, state });
          if (await take(row, claim, false))
            result = await lost(claim, sends, { reason, unread }, { canAsk, askNow: true });
          break;
        }
        case "waiting": {
          const waiting = (until: number | null, why = reason) =>
            resultOf({ state, reason: why, sends, dueAt: until, mayHaveArrived });
          if (acted || row.dueAt === null || row.dueAt > now()) return waiting(row.dueAt);
          if (hold > now())
            return waiting(
              hold,
              "The receiver asked to wait, or it did not answer another message.",
            );
          if (receiver.refused) return waiting(null, receiver.refused.message);
          if (behind)
            return waiting(
              row.dueAt,
              "Another message to this address waited longer and goes first.",
            );
          result = await send(row, claim);
          break;
        }
        default:
          return assertNever(state);
      }
      if (result) return result;
      // Another run took the message meanwhile. The next read tells what became of it.
      acted = true;
    }
    throw new Error(`The state of message ${id} did not settle.`);
  }

  return {
    deliver,
    // The run has ended. A failure here changes only the order of the next messages.
    end: () => storeCalls().catch((error) => reportAddonError(onError, error, { source: "job" })),
  };
}
