import {
  classifyClockifyError,
  classifyWriteOutcome,
} from "@apet97/clockify115-sdk/errors";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import type { Context } from "../generated/context.js";

type Reader = Pick<Context["webhooks.approvals"]["clockify"], "approvals">;
type Writer = Pick<Context["links.review"]["clockify"], "approvals">;
type Listed = Awaited<ReturnType<Reader["approvals"]["list"]>>[number];

/** Approval requests on each page of a list read. */
export const PAGE_SIZE = 50;
/** Pages of pending approval requests that one look-up reads before it stops. */
export const MAX_PAGES = 20;

/** One time entry of a submitted timesheet on a project of a client. seconds is null while the timer runs. */
export interface Entry {
  readonly id: string;
  readonly start: number;
  readonly seconds: number | null;
  readonly project: string;
  readonly description: string | null;
  readonly clientId: string;
  readonly clientName: string;
}

/** A pending approval request and its time entries for clients. */
export interface Submission {
  readonly requestId: string;
  readonly submittedAt: number;
  readonly ownerId: string;
  readonly ownerName: string;
  readonly timeZone: string;
  readonly periodStart: number;
  readonly periodEnd: number;
  readonly entries: readonly Entry[];
  /** The client of the project of each entry in the timesheet, null for an entry without one. */
  readonly clients: ReadonlySet<string | null>;
}

/** What one list of approval requests says about one request now. unknown: the bounded walk did not end. */
export type Found =
  | { readonly kind: "listed"; readonly item: Listed }
  | { readonly kind: "unlisted" }
  | { readonly kind: "unknown" };

/**
 * Why a recorded decision is not applied in Clockify. waiting: other clients of the timesheet did not approve yet.
 * partial: the timesheet has time that no approver checks. unconfirmed: Clockify gave no answer, or none yet.
 */
export const OUTCOMES = [
  "waiting",
  "partial",
  "unconfirmed",
  "forbidden",
  "gone",
  "not-pending",
  "refused",
] as const;
/** Why a recorded decision is not applied in Clockify. */
export type Outcome = (typeof OUTCOMES)[number];

function known<T>(value: T | null | undefined, field: string): T {
  if (value === null || value === undefined)
    throw new TypeError(`Clockify sent an approval request without ${field}.`);
  return value;
}

function instant(value: string | null | undefined, field: string) {
  const time = Date.parse(known(value, field));
  if (Number.isNaN(time))
    throw new TypeError(`Clockify sent an invalid ${field}.`);
  return time;
}

/** The pending submission in a listed approval request. */
export function submission(item: Listed): Submission {
  const request = known(item.approvalRequest, "approvalRequest");
  const owner = known(request.owner, "owner");
  const range = known(request.dateRange, "dateRange");
  const all = known(item.entries, "entries");
  return {
    requestId: known(request.id, "id"),
    submittedAt: instant(
      known(request.status, "status").updatedAt,
      "status.updatedAt",
    ),
    ownerId: known(owner.userId, "owner.userId"),
    ownerName: known(owner.userName, "owner.userName"),
    timeZone: known(owner.timeZone, "owner.timeZone"),
    periodStart: instant(range.start, "dateRange.start"),
    periodEnd: instant(range.end, "dateRange.end"),
    clients: new Set(all.map(({ project }) => project?.clientId || null)),
    entries: all.flatMap(({ project, ...entry }) => {
      if (!project?.clientId) return [];
      const interval = known(entry.timeInterval, "timeInterval");
      const start = instant(interval.start, "timeInterval.start");
      return [
        {
          id: known(entry.id, "entry id"),
          start,
          seconds: interval.end
            ? (instant(interval.end, "timeInterval.end") - start) / 1000
            : null,
          project: known(project.name, "project.name"),
          description: entry.description ?? null,
          clientId: project.clientId,
          clientName: known(project.clientName, "project.clientName"),
        },
      ];
    }),
  };
}

/** Find an approval request with a bounded walk over the list of one status. */
export async function find(
  clockify: Reader,
  requestId: string,
  status: "PENDING" | "APPROVED",
): Promise<Found> {
  for (let page = 1; page <= MAX_PAGES; page++) {
    const items = await clockify.approvals.list({
      status,
      "sort-column": "ID",
      "sort-order": "ASCENDING",
      page,
      "page-size": PAGE_SIZE,
    });
    const item = items.find(
      ({ approvalRequest }) => approvalRequest?.id === requestId,
    );
    if (item) return { kind: "listed", item };
    if (items.length < PAGE_SIZE) return { kind: "unlisted" };
  }
  return { kind: "unknown" };
}

/** How applying a decision in Clockify ended. */
export type Applied = Exclude<Outcome, "waiting" | "partial"> | "applied";

async function recheck(
  clockify: Reader,
  requestId: string,
  state: "APPROVED" | "REJECTED",
): Promise<Applied> {
  const pending = await find(clockify, requestId, "PENDING");
  if (pending.kind === "listed") return "refused";
  if (pending.kind === "unknown") return "unconfirmed";
  if (state === "REJECTED") return "not-pending";
  const approved = await find(clockify, requestId, "APPROVED");
  if (approved.kind === "listed") return "applied";
  return approved.kind === "unknown" ? "unconfirmed" : "not-pending";
}

/**
 * Change an approval request to the decision. Returns applied, also when the request already has that state,
 * or why the decision is not applied. Clockify does not list rejected requests, so only an approval can match.
 */
export async function apply(
  clockify: Writer,
  requestId: string,
  state: "APPROVED" | "REJECTED",
  note: string,
): Promise<Applied> {
  try {
    await clockify.approvals.updateStatus({
      approvalRequestId: requestId,
      state,
      note,
    });
    return "applied";
  } catch (error) {
    const status = classifyClockifyError(error)?.statusCode;
    if (status === 401 || status === 403) return "forbidden";
    if (status === 404) return "gone";
    if (classifyWriteOutcome(error) !== "definitely-failed")
      return "unconfirmed";
    return recheck(clockify, requestId, state).catch(
      () => "unconfirmed" as const,
    );
  }
}

/** The entries of one client, oldest first. */
export function entriesOf(
  submission: Submission,
  clientId: string,
): readonly Entry[] {
  return submission.entries
    .filter((entry) => entry.clientId === clientId)
    .sort((a, b) => a.start - b.start || a.id.localeCompare(b.id));
}

/** A digest that changes when any shown fact of the entries changes. */
export function digest(entries: readonly Entry[]): string {
  return bytesToHex(sha256(new TextEncoder().encode(JSON.stringify(entries))));
}
