import { writeOnce } from "@apet97/clockify-addon-sdk/define";
import { policy } from "@apet97/clockify115-sdk/behavior";
import {
  iterPages,
  type IterOptions,
  type PaginatedRequest,
} from "@apet97/clockify115-sdk/iter";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import type { Context } from "../generated/context.js";

type Reader = Pick<Context["webhooks.approvals"]["clockify"], "approvals">;
type Writer = Pick<Context["links.review"]["clockify"], "approvals">;
type Listed = Awaited<ReturnType<Reader["approvals"]["list"]>>[number];

/** Items on each page of a list read. Clockify gives at most 200. */
export const PAGE_SIZE = policy.addon.directorySize;
/** Pages of approval requests that one look-up reads before it stops. */
export const MAX_PAGES = policy.addon.directoryPages;

/** One time entry of a submitted timesheet on a project of a client. */
export interface Entry {
  readonly id: string;
  readonly start: number;
  readonly seconds: number;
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
  /** A request without a type holds the expenses of the period too. No link page shows them. */
  readonly hasExpenses: boolean;
}

/** What a walk over the list says about one approval request. */
export type Found =
  | { readonly kind: "listed"; readonly item: Listed }
  | { readonly kind: "unlisted" }
  | { readonly kind: "unknown" };

/**
 * Why a recorded decision is not applied in Clockify. waiting: other clients of the timesheet did not approve yet.
 * partial: the request has time or expenses that no approver checks. unconfirmed: Clockify gave no answer, or none yet.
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
    hasExpenses: Boolean(item.expenses?.length),
    entries: all.flatMap(({ project, ...entry }) => {
      if (!project?.clientId) return [];
      const interval = known(entry.timeInterval, "timeInterval");
      const start = instant(interval.start, "timeInterval.start");
      return [
        {
          id: known(entry.id, "entry id"),
          start,
          seconds: (instant(interval.end, "timeInterval.end") - start) / 1000,
          project: known(project.name, "project.name"),
          description: entry.description ?? null,
          clientId: project.clientId,
          clientName: known(project.clientName, "project.clientName"),
        },
      ];
    }),
  };
}

/**
 * Find approval requests in the list of one status. The newest change comes first, so a new timesheet is on the first
 * page. A decision about another request moves the rest of the list up while the add-on reads it, and a request can move
 * from a page that comes next to one that was read. So before it says unlisted it reads the pages again from the last
 * one to the first. unknown: the walk stopped at its bound, or a page came incomplete, so a request that the walk did
 * not see may still be there.
 */
export async function findAll(
  clockify: Reader,
  requestIds: readonly string[],
  status: "PENDING" | "APPROVED",
): Promise<(requestId: string) => Found> {
  const listed = new Map<string, Found>();
  let end: Found = { kind: "unlisted" };
  let last = 1;
  const incomplete = () => (end = { kind: "unknown" });
  /** Read pages until every request is found. */
  const read = async (options: IterOptions) => {
    for await (const { items, page } of iterPages(
      (request: PaginatedRequest) =>
        clockify.approvals.list({
          ...request,
          status,
          "sort-column": "UPDATED_AT",
          "sort-order": "DESCENDING",
        }),
      {},
      { pageSize: PAGE_SIZE, onPartialPage: incomplete, ...options },
    )) {
      last = page;
      for (const item of items) {
        const id = item.approvalRequest?.id;
        if (id && requestIds.includes(id))
          listed.set(id, { kind: "listed", item });
      }
      if (listed.size === requestIds.length) break;
    }
    return listed.size < requestIds.length && end.kind === "unlisted";
  };
  let missing = await read({ maxPages: MAX_PAGES, onTruncated: incomplete });
  for (let page = last - 1; missing && page > 0; page--)
    missing = await read({ startPage: page, maxPages: 1 });
  return (requestId) => listed.get(requestId) ?? end;
}

/** Find one approval request in the list of one status. */
export async function find(
  clockify: Reader,
  requestId: string,
  status: "PENDING" | "APPROVED",
): Promise<Found> {
  return (await findAll(clockify, [requestId], status))(requestId);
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
): Promise<Exclude<Outcome, "waiting" | "partial"> | "applied"> {
  // After a rate limit it sends the decision again while the request has time. A decision that Clockify did not take
  // then, or that got no clear answer, stays unconfirmed.
  const result = await writeOnce(
    () =>
      clockify.approvals.updateStatus({
        approvalRequestId: requestId,
        state,
        note,
      }),
    { extractId: false },
  );
  if (result.status === "applied") return "applied";
  if (result.status !== "refused") return "unconfirmed";
  if (result.statusCode === 401 || result.statusCode === 403)
    return "forbidden";
  if (result.statusCode === 404) return "gone";
  // Somebody else can have decided, so look what the request is now.
  try {
    const pending = await find(clockify, requestId, "PENDING");
    if (pending.kind !== "unlisted")
      return pending.kind === "listed" ? "refused" : "unconfirmed";
    if (state === "REJECTED") return "not-pending";
    const approved = await find(clockify, requestId, "APPROVED");
    if (approved.kind === "listed") return "applied";
    return approved.kind === "unknown" ? "unconfirmed" : "not-pending";
  } catch {
    return "unconfirmed";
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
