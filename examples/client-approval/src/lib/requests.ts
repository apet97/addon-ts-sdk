import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import type { Context } from "../generated/context.js";

type Clockify = Context["links.review"]["clockify"];
type Listed = Awaited<ReturnType<Clockify["approvals"]["list"]>>[number];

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
}

/** What Clockify says about one approval request now. */
export type LookUp =
  | { readonly kind: "pending"; readonly submission: Submission }
  | { readonly kind: "not-pending" }
  | { readonly kind: "unknown" };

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

function submission(item: Listed): Submission {
  const request = known(item.approvalRequest, "approvalRequest");
  const owner = known(request.owner, "owner");
  const range = known(request.dateRange, "dateRange");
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
    entries: known(item.entries, "entries").flatMap(({ project, ...entry }) => {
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

/** Find a pending approval request with a bounded walk over the list of pending requests. */
export async function lookUp(
  clockify: Pick<Clockify, "approvals">,
  requestId: string,
): Promise<LookUp> {
  for (let page = 1; page <= MAX_PAGES; page++) {
    const items = await clockify.approvals.list({
      status: "PENDING",
      "sort-column": "ID",
      "sort-order": "ASCENDING",
      page,
      "page-size": PAGE_SIZE,
    });
    const item = items.find(
      ({ approvalRequest }) => approvalRequest?.id === requestId,
    );
    if (item) return { kind: "pending", submission: submission(item) };
    if (items.length < PAGE_SIZE) return { kind: "not-pending" };
  }
  return { kind: "unknown" };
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
