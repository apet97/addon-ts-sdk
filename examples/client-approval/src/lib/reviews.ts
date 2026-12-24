import { DEFAULT_LINK_EXPIRY_SECONDS } from "@apet97/clockify-addon-sdk/define";
import {
  sql,
  sqlInt,
  sqlOptionalText,
  sqlText,
  type SqlDatabase,
  type SqlRow,
  type SqlStatement,
} from "@apet97/clockify-addon-sdk/stores/sql";
import type { RowPart } from "@apet97/clockify-addon-sdk/ui/blocks";
import type { Context } from "../generated/context.js";
import { approvers } from "./approvers.js";
import {
  MAX_PAGES,
  OUTCOMES,
  PAGE_SIZE,
  apply,
  digest,
  entriesOf,
  find,
  submission as pending,
  type Found,
  type Outcome,
  type Submission,
} from "./requests.js";

/** A link with less time left than this is expired. The SDK does not make a link for less, in seconds. */
const MIN_LEFT_SECONDS = 60;

/** The Clockify states that end a review. */
export const END_STATES = [
  "APPROVED",
  "REJECTED",
  "WITHDRAWN_SUBMISSION",
  "WITHDRAWN_APPROVAL",
] as const;
/** The Clockify state that ended a review. unlisted: the request is no longer pending, and nothing said why. */
export type EndState = (typeof END_STATES)[number] | "unlisted";

const ENDINGS: Readonly<Record<EndState, string>> = {
  APPROVED: "approved in Clockify",
  REJECTED: "rejected in Clockify",
  WITHDRAWN_SUBMISSION: "withdrawn by its owner in Clockify",
  WITHDRAWN_APPROVAL: "no longer approved in Clockify",
  unlisted: "no longer pending in Clockify",
};

/** What the manager page and the audit trail say about a decision that is not applied. */
export const NOT_APPLIED: Readonly<
  Record<Exclude<Outcome, "waiting">, string>
> = {
  partial:
    "the timesheet has time that no approver checks: time for no client or for a client without an approver. Or it has expenses, which no approver sees. Approve or reject the request in Clockify.",
  unconfirmed: "Clockify did not confirm it. Check the request in Clockify.",
  forbidden:
    "the add-on has no permission to change approval requests. Approve or reject the request in Clockify.",
  gone: "the request no longer exists in Clockify.",
  "not-pending":
    "the request is no longer pending in Clockify, after a newer submission or another decision.",
  refused: "Clockify refused it. Approve or reject the request in Clockify.",
};

/** A decision, the digest of the entries that it covers and why it is not applied in Clockify yet. */
export interface Verdict {
  readonly decision: "approved" | "rejected";
  readonly note: string;
  readonly decidedAt: number;
  readonly digest: string;
  readonly outcome: Outcome;
}

interface Base {
  readonly reviewId: string;
  readonly requestId: string;
  readonly ownerName: string;
  readonly timeZone: string;
  readonly periodStart: number;
  readonly periodEnd: number;
  readonly clientId: string;
  readonly clientName: string;
  readonly approver: string;
  readonly subject: string;
  readonly expiresAt: number;
  readonly viewed: string | null;
}

/**
 * The review of one client's part of one submission. Only an open review has a link that works. A review is stopped
 * when another client rejects the request, or while the timesheet has no time for its client.
 */
export type Review = Base &
  (
    | { readonly phase: "open" }
    | ({ readonly phase: "decided" | "changed" } & Verdict)
    | { readonly phase: "closed" | "superseded" | "stopped" }
  );

/** A review that waits for the approver or for a manager. */
export type Current = Extract<
  Review,
  { readonly phase: "open" | "decided" | "changed" }
>;

const EVENTS = [
  "prepared",
  "viewed",
  "approved",
  "rejected",
  "waiting",
  "stopped",
  "removed",
  "applied",
  "not-applied",
  "changed",
  "renewed",
  "closed",
  "superseded",
] as const;
/** An event of the audit trail. */
export type AuditEvent = (typeof EVENTS)[number];

/** Fail on a variant that the type does not allow. */
export function assertNever(value: never): never {
  throw new TypeError(`Unexpected variant ${JSON.stringify(value)}.`);
}

/** The SQL store. The spec declares one. */
export function database(db: SqlDatabase | undefined): SqlDatabase {
  if (!db) throw new Error("This add-on needs its SQL store.");
  return db;
}

function base(row: SqlRow): Base {
  const text = (field: string) => sqlText(row[field], field);
  const int = (field: string) => sqlInt(row[field], field);
  return {
    reviewId: text("review_id"),
    requestId: text("request_id"),
    ownerName: text("owner_name"),
    timeZone: text("time_zone"),
    periodStart: int("period_start"),
    periodEnd: int("period_end"),
    clientId: text("client_id"),
    clientName: text("client_name"),
    approver: text("approver"),
    subject: text("subject"),
    expiresAt: int("expires_at"),
    viewed: sqlOptionalText(row.viewed, "viewed") ?? null,
  };
}

function review(row: SqlRow): Review {
  const phase = sqlText(row.phase, "phase");
  const plain = (["open", "closed", "superseded", "stopped"] as const).find(
    (item) => item === phase,
  );
  if (plain) return { ...base(row), phase: plain };
  if (phase !== "decided" && phase !== "changed")
    throw new TypeError(`Unknown review phase ${phase}.`);
  const decision = sqlText(row.decision, "decision");
  if (decision !== "approved" && decision !== "rejected")
    throw new TypeError(`Unknown decision ${decision}.`);
  const outcome = OUTCOMES.find((item) => item === row.outcome);
  if (!outcome) throw new TypeError(`Unknown outcome ${String(row.outcome)}.`);
  return {
    ...base(row),
    phase,
    decision,
    note: sqlText(row.note, "note"),
    decidedAt: sqlInt(row.decided_at, "decided_at"),
    digest: sqlText(row.digest, "digest"),
    outcome,
  };
}

/** Whether the link of an open review has run out. */
export function expired(review: Base, now: number) {
  return review.expiresAt - now < MIN_LEFT_SECONDS * 1000;
}

/**
 * The reviews that a change in Clockify can still affect: the current ones, and a stopped one whose client can get time
 * again. After a rejection or an end in Clockify, a stopped review of that submission stays stopped.
 */
export const FOLLOWED =
  "(phase IN ('open', 'decided', 'changed') OR (phase = 'stopped' AND NOT EXISTS (SELECT 1 FROM reviews r WHERE r.workspace_id = reviews.workspace_id AND r.request_id = reviews.request_id AND r.submitted_at = reviews.submitted_at AND (r.phase = 'closed' OR r.decision = 'rejected'))))";

const LOCK =
  "UPDATE reviews SET phase = phase WHERE workspace_id = ? AND request_id = ?";

function logged(
  workspaceId: string,
  now: number,
  op: string,
  event: AuditEvent,
  detail: string,
) {
  return sql(
    "INSERT INTO audit (workspace_id, audit_id, at, review_id, event, detail) SELECT workspace_id, CAST(? AS TEXT) || review_id, ?, review_id, ?, ? FROM reviews WHERE workspace_id = ? AND op = ? RETURNING review_id",
    [op + ":", now, event, detail, workspaceId, op],
  );
}

async function audited(
  db: SqlDatabase,
  workspaceId: string,
  now: number,
  event: AuditEvent,
  detail: string,
  changes: (op: string) => readonly SqlStatement[],
): Promise<readonly string[]> {
  const op = crypto.randomUUID();
  const statements = changes(op);
  if (!statements.length) return [];
  const results = await db.atomic([
    ...statements,
    logged(workspaceId, now, op, event, detail),
  ]);
  return (results.at(-1) ?? []).map((row) =>
    sqlText(row.review_id, "review_id"),
  );
}

/** The review that a link opens. */
export async function bySubject(
  db: SqlDatabase,
  workspaceId: string,
  subject: string,
) {
  const row = (
    await db.run(
      sql("SELECT * FROM reviews WHERE workspace_id = ? AND subject = ?", [
        workspaceId,
        subject,
      ]),
    )
  ).at(0);
  return row && review(row);
}

/** Open, decided and changed reviews, newest period first. */
export async function current(
  db: SqlDatabase,
  workspaceId: string,
): Promise<readonly Current[]> {
  const rows = await db.run(
    sql(
      "SELECT * FROM reviews WHERE workspace_id = ? AND phase IN ('open', 'decided', 'changed') ORDER BY period_start DESC, review_id",
      [workspaceId],
    ),
  );
  return rows
    .map(review)
    .filter(
      (item): item is Current =>
        item.phase === "open" ||
        item.phase === "decided" ||
        item.phase === "changed",
    );
}

/** How many audit events a workspace has. */
export async function trailLength(db: SqlDatabase, workspaceId: string) {
  const [row] = await db.run(
    sql("SELECT COUNT(*) AS n FROM audit WHERE workspace_id = ?", [
      workspaceId,
    ]),
  );
  return sqlInt(row?.n, "n");
}

/** Events of one moment follow the order of EVENTS, so what came of a decision stands above the decision. */
const STEP = `CASE a.event ${EVENTS.map((event, step) => `WHEN '${event}' THEN ${step}`).join(" ")} END`;

/** One part of the audit events, newest first. */
export async function trail(
  db: SqlDatabase,
  workspaceId: string,
  { limit, offset }: Pick<RowPart, "limit" | "offset">,
) {
  const rows = await db.run(
    sql(
      `SELECT a.audit_id, a.at, a.event, a.detail, r.* FROM audit a JOIN reviews r ON r.workspace_id = a.workspace_id AND r.review_id = a.review_id WHERE a.workspace_id = ? ORDER BY a.at DESC, ${STEP} DESC, r.client_name, a.audit_id LIMIT ? OFFSET ?`,
      [workspaceId, limit, offset],
    ),
  );
  return rows.map((row) => {
    const event = EVENTS.find((item) => item === row.event);
    if (!event)
      throw new TypeError(`Unknown audit event ${String(row.event)}.`);
    return {
      auditId: sqlText(row.audit_id, "audit_id"),
      at: sqlInt(row.at, "at"),
      event,
      detail: sqlText(row.detail, "detail"),
      review: base(row),
    };
  });
}

/**
 * Complete a request whose reviews are all approved. That happens here when the last review that it waited for ended
 * because its client has no time left, or when the time that no approver checks is gone. One caller applies it.
 */
async function complete(
  ctx: Pick<Context["links.review"], "db" | "workspaceId" | "clockify" | "now">,
  requestId: string,
  partial: boolean,
) {
  const db = database(ctx.db);
  const { workspaceId } = ctx;
  const request = [workspaceId, requestId];
  const [, completed] = await db.atomic([
    sql(LOCK, request),
    sql(
      `UPDATE reviews SET outcome = 'unconfirmed' WHERE workspace_id = ? AND request_id = ? AND phase = 'decided' AND decision = 'approved' AND outcome IN (${partial ? "'waiting'" : "'waiting', 'partial'"}) AND NOT EXISTS (SELECT 1 FROM reviews r WHERE r.workspace_id = reviews.workspace_id AND r.request_id = reviews.request_id AND r.phase IN ('open', 'changed')) RETURNING review_id`,
      request,
    ),
  ]);
  if (!completed?.length) return;
  const result = partial
    ? "partial"
    : await apply(ctx.clockify, requestId, "APPROVED", "");
  await settle(db, workspaceId, ctx.now(), requestId, "APPROVED", result);
}

/**
 * Whether a read of the timesheet ends a review, takes an approval away or completes the request. An overlapping
 * delivery can have read a newer timesheet, so this needs a second read.
 */
function decisive(
  reviews: readonly Review[],
  submission: Submission,
  partial: boolean,
) {
  const live = reviews.filter(
    (item): item is Current =>
      item.phase === "open" ||
      item.phase === "changed" ||
      (item.phase === "decided" && item.decision === "approved"),
  );
  return (
    live.some(
      (item) =>
        !submission.clients.has(item.clientId) || outdated(item, submission),
    ) ||
    (live.every(({ phase }) => phase === "decided") &&
      live.some(
        (item) =>
          item.phase === "decided" &&
          (item.outcome === "waiting" ||
            (item.outcome === "partial" && !partial)),
      ))
  );
}

/** Whether an approval covers other entries than the timesheet has now for its client. */
function outdated(item: Review, submission: Submission) {
  return (
    item.phase === "decided" &&
    item.decision === "approved" &&
    item.digest !== digest(entriesOf(submission, item.clientId))
  );
}

/**
 * Bring the reviews of one approval request in line with Clockify. For a pending request, supersede the reviews of
 * older submissions, end the reviews of clients without time in the timesheet, prepare a review for each named
 * approver, mark approvals whose entries changed, and apply the approvals when no client is left to wait for.
 * Otherwise close the reviews. Returns the pending submission, if any, and whether a part of it has no approver:
 * expenses, or time for no client or for a client without one. `found` is the request as the caller already read it. Only a
 * `confirmed` read, which follows another one, ends a review, marks an approval as changed or applies the approvals.
 */
export async function sync(
  ctx: Pick<Context["links.review"], "db" | "workspaceId" | "clockify" | "now">,
  requestId: string,
  ended: EndState,
  found?: Found,
  confirmed = false,
): Promise<
  { readonly submission: Submission; readonly partial: boolean } | undefined
> {
  const db = database(ctx.db);
  const { workspaceId } = ctx;
  const now = ctx.now();
  found ??= await find(ctx.clockify, requestId, "PENDING");
  if (found.kind === "unknown")
    throw new Error(
      `Clockify did not list every pending approval request. The add-on reads at most ${MAX_PAGES * PAGE_SIZE}.`,
    );
  if (found.kind === "unlisted") {
    // Clockify's event about a decision of the add-on can come before the answer to it, or instead of it. A changed
    // review gets no such confirmation: a manager can have approved entries that the approver never saw.
    if (ended === "APPROVED" || ended === "REJECTED")
      await audited(db, workspaceId, now, "applied", ended, (op) => [
        sql(
          "UPDATE reviews SET phase = 'closed', state = ?, op = ? WHERE workspace_id = ? AND request_id = ? AND phase = 'decided' AND decision = ? AND outcome = 'unconfirmed'",
          [
            ended,
            op,
            workspaceId,
            requestId,
            ended === "APPROVED" ? "approved" : "rejected",
          ],
        ),
      ]);
    await audited(db, workspaceId, now, "closed", ENDINGS[ended], (op) => [
      sql(
        `UPDATE reviews SET phase = 'closed', state = ?, op = ? WHERE workspace_id = ? AND request_id = ? AND ${FOLLOWED}`,
        [ended, op, workspaceId, requestId],
      ),
    ]);
    return undefined;
  }
  const submission = pending(found.item);
  const { submittedAt, ownerId, periodStart } = submission;
  await audited(db, workspaceId, now, "superseded", "", (op) => [
    sql(
      `UPDATE reviews SET phase = 'superseded', op = ? WHERE workspace_id = ? AND owner_id = ? AND period_start = ? AND submitted_at < ? AND ${FOLLOWED}`,
      [op, workspaceId, ownerId, periodStart, submittedAt],
    ),
  ]);
  const named = await approvers(db, workspaceId);
  const submitted = sql(
    "SELECT * FROM reviews WHERE workspace_id = ? AND request_id = ? AND submitted_at = ?",
    [workspaceId, requestId, submittedAt],
  );
  const before = (await db.run(submitted)).map(review);
  // The settings can lose an approver after the link was made. The link still works, and an approval still counts.
  const checked = new Set([
    ...named.keys(),
    ...before
      .filter(({ phase }) => phase !== "stopped")
      .map(({ clientId }) => clientId),
  ]);
  const partial =
    submission.hasExpenses ||
    [...submission.clients].some(
      (clientId) => clientId === null || !checked.has(clientId),
    );
  if (!confirmed && decisive(before, submission, partial))
    return sync(ctx, requestId, ended, undefined, true);
  const present = [...submission.clients].filter((id) => id !== null);
  const removed = await audited(db, workspaceId, now, "removed", "", (op) =>
    confirmed
      ? [
          sql(
            `UPDATE reviews SET phase = 'stopped', op = ? WHERE workspace_id = ? AND request_id = ? AND submitted_at = ? AND (phase IN ('open', 'changed') OR (phase = 'decided' AND decision = 'approved'))${present.length ? ` AND client_id NOT IN (${present.map(() => "?").join(", ")})` : ""}`,
            [op, workspaceId, requestId, submittedAt, ...present],
          ),
        ]
      : [],
  );
  const clients = new Map(
    submission.entries.flatMap(({ clientId, clientName }) => {
      const approver = named.get(clientId);
      return approver ? [[clientId, { clientName, approver }] as const] : [];
    }),
  );
  const expiresAt = now + DEFAULT_LINK_EXPIRY_SECONDS * 1000;
  // A new review starts as stopped, so one rule opens it and a review whose client has time again.
  const prepared = await audited(db, workspaceId, now, "prepared", "", (op) => [
    sql(LOCK, [workspaceId, requestId]),
    ...[...clients].flatMap(([clientId, { clientName, approver }]) => [
      sql(
        "INSERT INTO reviews (workspace_id, review_id, request_id, submitted_at, owner_id, owner_name, time_zone, period_start, period_end, client_id, client_name, approver, phase, subject, expires_at, note, op) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'stopped', ?, ?, '', '') ON CONFLICT (workspace_id, request_id, submitted_at, client_id) DO NOTHING",
        [
          workspaceId,
          crypto.randomUUID(),
          requestId,
          submittedAt,
          ownerId,
          submission.ownerName,
          submission.timeZone,
          periodStart,
          submission.periodEnd,
          clientId,
          clientName,
          approver,
          crypto.randomUUID(),
          expiresAt,
        ],
      ),
      sql(
        `UPDATE reviews SET phase = 'open', approver = ?, subject = ?, expires_at = ?, viewed = NULL, outcome = NULL, op = ? WHERE workspace_id = ? AND request_id = ? AND submitted_at = ? AND client_id = ? AND phase = 'stopped' AND ${FOLLOWED}`,
        [
          approver,
          crypto.randomUUID(),
          expiresAt,
          op,
          workspaceId,
          requestId,
          submittedAt,
          clientId,
        ],
      ),
    ]),
  ]);
  const rows = await db.run(submitted);
  // An overlapping delivery can have read a newer timesheet. Read it again after a change to the set of clients.
  if (removed.length || (prepared.length && prepared.length < rows.length))
    return sync(ctx, requestId, ended, undefined, true);
  if (!confirmed) return { submission, partial };
  await audited(db, workspaceId, now, "changed", "", (op) =>
    rows
      .map(review)
      .flatMap((item) =>
        item.phase === "decided" && outdated(item, submission)
          ? [
              sql(
                "UPDATE reviews SET phase = 'changed', op = ? WHERE workspace_id = ? AND review_id = ? AND phase = 'decided' AND digest = ?",
                [op, workspaceId, item.reviewId, item.digest],
              ),
            ]
          : [],
      ),
  );
  await complete(ctx, requestId, partial);
  return { submission, partial };
}

/** Record that the approver saw entries with this digest. */
export async function view(
  db: SqlDatabase,
  workspaceId: string,
  now: number,
  review: Review,
  seen: string,
) {
  await audited(db, workspaceId, now, "viewed", "", (op) => [
    sql(
      "UPDATE reviews SET viewed = ?, op = ? WHERE workspace_id = ? AND review_id = ? AND subject = ? AND phase = 'open' AND (viewed IS NULL OR viewed <> ?)",
      [seen, op, workspaceId, review.reviewId, review.subject, seen],
    ),
  ]);
}

/**
 * Record a decision once. The transaction first locks the reviews of the request, so the decisions on one request
 * run one at a time. A rejection is complete and stops the other reviews of the request. An approval is complete
 * when no review of the request waits for its approver; then every decided review of the request waits for
 * Clockify. The caller applies a complete decision. gone: the link was used, renewed or ended, or the approver saw
 * other entries.
 */
export async function decide(
  db: SqlDatabase,
  workspaceId: string,
  now: number,
  review: Review,
  verdict: Omit<Verdict, "decidedAt" | "outcome">,
): Promise<"complete" | "waiting" | "gone"> {
  const op = crypto.randomUUID();
  const others = crypto.randomUUID();
  const request = [workspaceId, review.requestId];
  const decided =
    "EXISTS (SELECT 1 FROM reviews WHERE workspace_id = ? AND op = ?)";
  const approved = verdict.decision === "approved";
  const [, recorded, completed] = await db.atomic([
    sql(LOCK, request),
    sql(
      "UPDATE reviews SET phase = 'decided', decision = ?, note = ?, digest = ?, decided_at = ?, outcome = ?, op = ? WHERE workspace_id = ? AND review_id = ? AND subject = ? AND phase = 'open' AND viewed = ? RETURNING review_id",
      [
        verdict.decision,
        verdict.note,
        verdict.digest,
        now,
        approved ? "waiting" : "unconfirmed",
        op,
        workspaceId,
        review.reviewId,
        review.subject,
        verdict.digest,
      ],
    ),
    approved
      ? sql(
          `UPDATE reviews SET outcome = 'unconfirmed' WHERE workspace_id = ? AND request_id = ? AND phase = 'decided' AND ${decided} AND NOT EXISTS (SELECT 1 FROM reviews WHERE workspace_id = ? AND request_id = ? AND phase IN ('open', 'changed')) RETURNING review_id`,
          [...request, workspaceId, op, ...request],
        )
      : sql(
          `UPDATE reviews SET phase = 'stopped', op = ? WHERE workspace_id = ? AND request_id = ? AND review_id <> ? AND phase IN ('open', 'decided', 'changed') AND ${decided} RETURNING review_id`,
          [others, ...request, review.reviewId, workspaceId, op],
        ),
    logged(workspaceId, now, op, verdict.decision, verdict.note),
    logged(workspaceId, now, others, "stopped", review.clientName),
  ]);
  if (!recorded?.length) return "gone";
  return approved && !completed?.length ? "waiting" : "complete";
}

/** How many clients of one request approved, and the clients that it still waits for. */
export function tally(reviews: readonly Current[]) {
  const waiting = reviews
    .filter(({ phase }) => phase !== "decided")
    .map(({ clientName }) => clientName)
    .sort();
  return `Approved by ${reviews.length - waiting.length} of ${reviews.length} clients; waiting for: ${waiting.join(", ")}`;
}

/** Record in the audit trail that an approval waits for the other clients of its request. */
export async function waiting(
  db: SqlDatabase,
  workspaceId: string,
  now: number,
  review: Review,
) {
  const request = (await current(db, workspaceId)).filter(
    ({ requestId }) => requestId === review.requestId,
  );
  await audited(db, workspaceId, now, "waiting", tally(request), (op) => [
    sql(
      "UPDATE reviews SET op = ? WHERE workspace_id = ? AND review_id = ? AND phase = 'decided' AND outcome = 'waiting'",
      [op, workspaceId, review.reviewId],
    ),
  ]);
}

/** Record how applying the decisions of a request in Clockify ended. An applied decision closes their reviews. */
export async function settle(
  db: SqlDatabase,
  workspaceId: string,
  now: number,
  requestId: string,
  state: "APPROVED" | "REJECTED",
  result: Exclude<Outcome, "waiting"> | "applied",
) {
  const applied = result === "applied";
  const [event, detail] = applied
    ? (["applied", state] as const)
    : (["not-applied", NOT_APPLIED[result]] as const);
  await audited(db, workspaceId, now, event, detail, (op) => [
    sql(
      `UPDATE reviews SET ${applied ? "phase = 'closed', state" : "outcome"} = ?, op = ? WHERE workspace_id = ? AND request_id = ? AND phase IN ('decided', 'changed') AND outcome = 'unconfirmed'`,
      [applied ? state : result, op, workspaceId, requestId],
    ),
  ]);
}

/** Give each expired link and each changed decision a new link. Returns how many reviews got one. */
export async function renew(
  db: SqlDatabase,
  workspaceId: string,
  now: number,
  userId: string,
) {
  const due = (await current(db, workspaceId)).filter(
    (item) =>
      item.phase === "changed" || (item.phase === "open" && expired(item, now)),
  );
  const renewed = await audited(db, workspaceId, now, "renewed", userId, (op) =>
    due.map((item) =>
      sql(
        "UPDATE reviews SET phase = 'open', subject = ?, expires_at = ?, viewed = NULL, outcome = NULL, op = ? WHERE workspace_id = ? AND review_id = ? AND subject = ? AND phase = ?",
        [
          crypto.randomUUID(),
          now + DEFAULT_LINK_EXPIRY_SECONDS * 1000,
          op,
          workspaceId,
          item.reviewId,
          item.subject,
          item.phase,
        ],
      ),
    ),
  );
  return renewed.length;
}
