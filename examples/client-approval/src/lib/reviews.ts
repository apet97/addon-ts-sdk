import {
  sql,
  sqlInt,
  sqlOptionalText,
  sqlText,
  type SqlDatabase,
  type SqlRow,
  type SqlStatement,
} from "@apet97/clockify-addon-sdk/stores/sql";
import type { Context } from "../generated/context.js";
import { approvers } from "./approvers.js";
import {
  MAX_PAGES,
  OUTCOMES,
  PAGE_SIZE,
  digest,
  entriesOf,
  find,
  submission as pending,
  type Outcome,
  type Submission,
} from "./requests.js";

/** How long a new link works: seven days, in seconds. */
export const LINK_SECONDS = 7 * 86_400;
/** A link with less time left than this is expired. The SDK does not make a link for less, in seconds. */
export const MIN_LEFT_SECONDS = 60;
/** The most reviews, and the most audit events, that one read returns. */
export const MAX_ROWS = 500;
/** The most decided requests of one person that a time entry change checks again. */
export const MAX_RECHECKS = 10;

/** What the approver decided. */
export type Decision = "approved" | "rejected";

/** The Clockify state that ended a review. unlisted: the request is no longer pending, and nothing said why. */
export type EndState =
  | "APPROVED"
  | "REJECTED"
  | "WITHDRAWN_SUBMISSION"
  | "WITHDRAWN_APPROVAL"
  | "unlisted";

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
    "the timesheet has time that no approver checks: time for no client or for a client without an approver. Approve or reject the request in Clockify.",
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
  readonly decision: Decision;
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
 * The review of one client's part of one submission. Only an open review has a link that works. A rejection
 * stops the other reviews of its request.
 */
export type Review = Base &
  (
    | { readonly phase: "open" }
    | ({ readonly phase: "decided" | "changed" } & Verdict)
    | { readonly phase: "closed" | "superseded" | "stopped" }
  );

/** What recording a decision did. complete: the decision ends the asking, so the caller applies it. */
export type Recorded = "complete" | "waiting" | "gone";

/** A review that waits for the approver or for a manager. */
export type Current = Extract<
  Review,
  { readonly phase: "open" | "decided" | "changed" }
>;

/** An event of the audit trail. */
export type AuditEvent =
  | "prepared"
  | "viewed"
  | "approved"
  | "rejected"
  | "waiting"
  | "stopped"
  | "applied"
  | "not-applied"
  | "changed"
  | "renewed"
  | "closed"
  | "superseded";

/** One audit event with the review that it is about. */
export interface Audited {
  readonly auditId: string;
  readonly at: number;
  readonly event: AuditEvent;
  readonly detail: string;
  readonly review: Base;
}

/** Fail on a variant that the type does not allow. */
export function assertNever(value: never): never {
  throw new TypeError(`Unexpected variant ${JSON.stringify(value)}.`);
}

/** The SQL store. The spec declares one. */
export function database(db: SqlDatabase | undefined): SqlDatabase {
  if (!db) throw new Error("This add-on needs its SQL store.");
  return db;
}

const EVENTS: readonly AuditEvent[] = [
  "prepared",
  "viewed",
  "approved",
  "rejected",
  "waiting",
  "stopped",
  "applied",
  "not-applied",
  "changed",
  "renewed",
  "closed",
  "superseded",
];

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
  if (
    phase === "open" ||
    phase === "closed" ||
    phase === "superseded" ||
    phase === "stopped"
  )
    return { ...base(row), phase };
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

function logged(
  workspaceId: string,
  op: string,
  event: AuditEvent,
  detail: string,
) {
  return sql(
    "INSERT INTO audit (workspace_id, audit_id, at, review_id, event, detail) SELECT workspace_id, CAST(? AS TEXT) || review_id, ?, review_id, ?, ? FROM reviews WHERE workspace_id = ? AND op = ? RETURNING review_id",
    [op + ":", Date.now(), event, detail, workspaceId, op],
  );
}

async function audited(
  db: SqlDatabase,
  workspaceId: string,
  event: AuditEvent,
  detail: string,
  changes: (op: string) => readonly SqlStatement[],
): Promise<readonly string[]> {
  const op = crypto.randomUUID();
  const statements = changes(op);
  if (!statements.length) return [];
  const results = await db.atomic([
    ...statements,
    logged(workspaceId, op, event, detail),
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
      "SELECT * FROM reviews WHERE workspace_id = ? AND phase IN ('open', 'decided', 'changed') ORDER BY period_start DESC, review_id LIMIT ?",
      [workspaceId, MAX_ROWS],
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

/** The latest audit events. */
export async function trail(
  db: SqlDatabase,
  workspaceId: string,
): Promise<readonly Audited[]> {
  const rows = await db.run(
    sql(
      "SELECT a.audit_id, a.at, a.event, a.detail, r.* FROM audit a JOIN reviews r ON r.workspace_id = a.workspace_id AND r.review_id = a.review_id WHERE a.workspace_id = ? ORDER BY a.at DESC, a.audit_id LIMIT ?",
      [workspaceId, MAX_ROWS],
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

async function prepare(
  db: SqlDatabase,
  workspaceId: string,
  submission: Submission,
): Promise<boolean> {
  const { requestId, submittedAt, ownerId, periodStart } = submission;
  await audited(db, workspaceId, "superseded", "", (op) => [
    sql(
      "UPDATE reviews SET phase = 'superseded', op = ? WHERE workspace_id = ? AND owner_id = ? AND period_start = ? AND submitted_at < ? AND phase IN ('open', 'decided', 'changed')",
      [op, workspaceId, ownerId, periodStart, submittedAt],
    ),
  ]);
  const named = await approvers(db, workspaceId);
  const clients = new Map(
    submission.entries.flatMap(({ clientId, clientName }) => {
      const approver = named.get(clientId);
      return approver ? [[clientId, { clientName, approver }] as const] : [];
    }),
  );
  const expiresAt = Date.now() + LINK_SECONDS * 1000;
  await audited(db, workspaceId, "prepared", "", (op) =>
    [...clients].map(([clientId, { clientName, approver }]) =>
      sql(
        "INSERT INTO reviews (workspace_id, review_id, request_id, submitted_at, owner_id, owner_name, time_zone, period_start, period_end, client_id, client_name, approver, phase, subject, expires_at, note, op) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, '', ?) ON CONFLICT (workspace_id, request_id, submitted_at, client_id) DO NOTHING",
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
          op,
        ],
      ),
    ),
  );
  const rows = await db.run(
    sql(
      "SELECT * FROM reviews WHERE workspace_id = ? AND request_id = ? AND phase = 'decided' AND decision = 'approved'",
      [workspaceId, requestId],
    ),
  );
  await audited(db, workspaceId, "changed", "", (op) =>
    rows
      .map(review)
      .flatMap((item) =>
        item.phase === "decided" &&
        item.digest !== digest(entriesOf(submission, item.clientId))
          ? [
              sql(
                "UPDATE reviews SET phase = 'changed', op = ? WHERE workspace_id = ? AND review_id = ? AND phase = 'decided' AND digest = ?",
                [op, workspaceId, item.reviewId, item.digest],
              ),
            ]
          : [],
      ),
  );
  return [...submission.clients].some(
    (clientId) => clientId === null || !named.has(clientId),
  );
}

/**
 * Bring the reviews of one approval request in line with Clockify. For a pending request, prepare a review for
 * each named approver, supersede the reviews of older submissions and mark approvals whose entries changed.
 * Otherwise close the reviews. Returns the pending submission, if any, and whether some of its time has no
 * approver: time for no client or for a client without one.
 */
export async function sync(
  ctx: Pick<Context["webhooks.approvals"], "db" | "workspaceId" | "clockify">,
  requestId: string,
  ended: EndState,
): Promise<
  { readonly submission: Submission; readonly partial: boolean } | undefined
> {
  const db = database(ctx.db);
  const found = await find(ctx.clockify, requestId, "PENDING");
  switch (found.kind) {
    case "listed": {
      const submission = pending(found.item);
      return {
        submission,
        partial: await prepare(db, ctx.workspaceId, submission),
      };
    }
    case "unlisted":
      await audited(db, ctx.workspaceId, "closed", ENDINGS[ended], (op) => [
        sql(
          "UPDATE reviews SET phase = 'closed', state = ?, op = ? WHERE workspace_id = ? AND request_id = ? AND phase IN ('open', 'decided', 'changed')",
          [ended, op, ctx.workspaceId, requestId],
        ),
      ]);
      return undefined;
    case "unknown":
      throw new Error(
        `Clockify lists more than ${MAX_PAGES * PAGE_SIZE} pending approval requests.`,
      );
    default:
      return assertNever(found);
  }
}

/** The requests with a decided review of one person, newest period first. */
export async function decidedRequests(
  db: SqlDatabase,
  workspaceId: string,
  ownerId: string,
) {
  const rows = await db.run(
    sql(
      "SELECT request_id FROM reviews WHERE workspace_id = ? AND owner_id = ? AND phase = 'decided' GROUP BY request_id ORDER BY MAX(period_start) DESC, request_id LIMIT ?",
      [workspaceId, ownerId, MAX_RECHECKS],
    ),
  );
  return rows.map((row) => sqlText(row.request_id, "request_id"));
}

/** Record that the approver saw entries with this digest. */
export async function view(
  db: SqlDatabase,
  workspaceId: string,
  review: Review,
  seen: string,
) {
  await audited(db, workspaceId, "viewed", "", (op) => [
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
 * Clockify. gone: the link was used, renewed or ended, or the approver saw other entries.
 */
export async function decide(
  db: SqlDatabase,
  workspaceId: string,
  review: Review,
  verdict: Omit<Verdict, "decidedAt" | "outcome">,
): Promise<Recorded> {
  const op = crypto.randomUUID();
  const others = crypto.randomUUID();
  const request = [workspaceId, review.requestId];
  const decided =
    "EXISTS (SELECT 1 FROM reviews WHERE workspace_id = ? AND op = ?)";
  const approved = verdict.decision === "approved";
  const [, recorded, completed] = await db.atomic([
    sql(
      "UPDATE reviews SET phase = phase WHERE workspace_id = ? AND request_id = ?",
      request,
    ),
    sql(
      "UPDATE reviews SET phase = 'decided', decision = ?, note = ?, digest = ?, decided_at = ?, outcome = ?, op = ? WHERE workspace_id = ? AND review_id = ? AND subject = ? AND phase = 'open' AND viewed = ? RETURNING review_id",
      [
        verdict.decision,
        verdict.note,
        verdict.digest,
        Date.now(),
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
    logged(workspaceId, op, verdict.decision, verdict.note),
    logged(workspaceId, others, "stopped", review.clientName),
  ]);
  if (!recorded.length) return "gone";
  return approved && !completed.length ? "waiting" : "complete";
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
  review: Review,
) {
  const request = (await current(db, workspaceId)).filter(
    ({ requestId }) => requestId === review.requestId,
  );
  await audited(db, workspaceId, "waiting", tally(request), (op) => [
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
  requestId: string,
  state: "APPROVED" | "REJECTED",
  result: Exclude<Outcome, "waiting"> | "applied",
) {
  const where =
    "WHERE workspace_id = ? AND request_id = ? AND phase IN ('decided', 'changed') AND outcome = 'unconfirmed'";
  const target = [workspaceId, requestId];
  await (result === "applied"
    ? audited(db, workspaceId, "applied", state, (op) => [
        sql(`UPDATE reviews SET phase = 'closed', state = ?, op = ? ${where}`, [
          state,
          op,
          ...target,
        ]),
      ])
    : audited(db, workspaceId, "not-applied", NOT_APPLIED[result], (op) => [
        sql(`UPDATE reviews SET outcome = ?, op = ? ${where}`, [
          result,
          op,
          ...target,
        ]),
      ]));
}

/** Give each expired link and each changed decision a new link. Returns how many reviews got one. */
export async function renew(
  db: SqlDatabase,
  workspaceId: string,
  userId: string,
) {
  const now = Date.now();
  const due = (await current(db, workspaceId)).filter(
    (item) =>
      item.phase === "changed" || (item.phase === "open" && expired(item, now)),
  );
  const renewed = await audited(db, workspaceId, "renewed", userId, (op) =>
    due.map((item) =>
      sql(
        "UPDATE reviews SET phase = 'open', subject = ?, expires_at = ?, viewed = NULL, outcome = NULL, op = ? WHERE workspace_id = ? AND review_id = ? AND subject = ? AND phase = ?",
        [
          crypto.randomUUID(),
          now + LINK_SECONDS * 1000,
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
