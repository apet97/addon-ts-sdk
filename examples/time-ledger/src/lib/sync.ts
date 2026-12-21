import { iterPages, type PaginatedRequest } from "@apet97/clockify115-sdk/iter";
import type { SqlDatabase } from "@apet97/clockify-addon-sdk/stores/sql";
import type { Context } from "../generated/context.js";
import { finished, replaceUser, type Entry } from "./ledger.js";

/** Small pages keep each request short. A walk stops at a repeated or skipped page, so a partial list never deletes rows. */
export const PAGE_SIZE = 50;
const MAX_PAGES = 200;

type Clockify = Context["jobs.reconcile"]["clockify"];

const complete = {
  pageSize: PAGE_SIZE,
  maxPages: MAX_PAGES,
  onPartialPage: ({ page }: { readonly page: number }) => {
    throw new Error(`Page ${page} of a list came back partial.`);
  },
  onTruncated: () => {
    throw new Error(`A list has more than ${MAX_PAGES} pages.`);
  },
};

export async function userIds(clockify: Clockify): Promise<string[]> {
  const ids: string[] = [];
  for await (const { items } of iterPages(
    (page: PaginatedRequest) =>
      clockify.users.list({ ...page, "include-roles": false, status: "ALL" }),
    {},
    complete,
  ))
    for (const user of items) ids.push(user.id);
  return ids;
}

/** Every finished entry of one user, from a complete walk of their entries. */
async function entriesOf(clockify: Clockify, userId: string): Promise<Entry[]> {
  const entries: Entry[] = [];
  for await (const { items } of iterPages(
    // Every entry, whenever it started: the request names no start or end.
    (page: PaginatedRequest) =>
      clockify.timeEntries.listForUser({
        userId,
        page: page.page,
        "page-size": page["page-size"],
      }),
    {},
    complete,
  ))
    for (const item of items) {
      const entry = finished({ ...item, userId });
      if (entry) entries.push(entry);
    }
  return entries;
}

/** Bring one user's ledger rows in line with Clockify. */
export async function syncUser(
  db: SqlDatabase,
  clockify: Clockify,
  workspaceId: string,
  userId: string,
  fence: () => Promise<unknown>,
): Promise<number> {
  const entries = await entriesOf(clockify, userId);
  await fence();
  await replaceUser(db, workspaceId, userId, entries);
  return entries.length;
}
