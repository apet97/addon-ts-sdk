import { policy } from "@apet97/clockify115-sdk/behavior";
import { entryListBounds } from "@apet97/clockify115-sdk/dates";
import { iterPages, type IterOptions } from "@apet97/clockify115-sdk/iter";
import { requiredEntryFields } from "@apet97/clockify115-sdk/timer";
import type { JobHandler } from "../generated/handlers.js";
import { database, recordEntry } from "../lib/entries.js";

const BACKFILL_DAYS = policy.addon.auditWindow;
const DAY_MS = 86_400_000;
const PAGE_SIZE = policy.addon.directorySize;
const MAX_PAGES = policy.addon.directoryPages;

const complete: IterOptions = {
  pageSize: PAGE_SIZE,
  maxPages: MAX_PAGES,
  onTruncated: () => {
    throw new Error(`A list has more than ${MAX_PAGES} pages.`);
  },
  onPartialPage: ({ page }) => {
    throw new Error(`Page ${page} of a list is incomplete.`);
  },
};

const handler: JobHandler<"jobs.backfill"> = async (ctx) => {
  const startedAt = Date.now();
  const db = database(ctx.db);
  const { clockify } = ctx;
  const { workspaceSettings } = await clockify.workspaces.get();
  const required = requiredEntryFields(workspaceSettings);
  const window = entryListBounds({
    start: new Date(startedAt - BACKFILL_DAYS * DAY_MS).toISOString(),
    end: new Date(startedAt).toISOString(),
  });
  type Users = Parameters<typeof clockify.users.list>[0];
  type Entries = Parameters<typeof clockify.timeEntries.listForUser>[0];
  const listUsers = (request: Users) => clockify.users.list(request);
  const listEntries = (request: Entries) =>
    clockify.timeEntries.listForUser(request);
  let users = 0;
  let entries = 0;
  for await (const userPage of iterPages(
    listUsers,
    { status: "ALL", "include-roles": false },
    complete,
  )) {
    for (const user of userPage.items) {
      users++;
      for await (const entryPage of iterPages(
        listEntries,
        { userId: user.id, ...window },
        complete,
      )) {
        if (!entryPage.items.length) continue;
        await ctx.fence();
        await db.atomic(
          entryPage.items.map((entry) =>
            recordEntry(
              ctx.workspaceId,
              required,
              { ...entry, userId: user.id },
              { kind: "listed", startedAt },
            ),
          ),
        );
        entries += entryPage.items.length;
      }
    }
  }
  return { users, entries };
};
export default handler;
