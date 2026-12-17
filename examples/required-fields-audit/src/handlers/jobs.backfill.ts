import { entryListBounds } from "@apet97/clockify115-sdk/dates";
import { iterPages, type IterOptions } from "@apet97/clockify115-sdk/iter";
import { requiredEntryFields } from "@apet97/clockify115-sdk/timer";
import type { JobHandler } from "../generated/handlers.js";
import { patient } from "../lib/clockify.js";
import { database, recordEntry } from "../lib/entries.js";

const BACKFILL_DAYS = 30;
const DAY_MS = 86_400_000;
const PAGE_SIZE = 200;
const MAX_PAGES = 50;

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
  const fence = () => ctx.fence();
  const { clockify } = ctx;
  const { workspaceSettings } = await patient(
    () => clockify.workspaces.get(),
    fence,
  );
  const required = requiredEntryFields(workspaceSettings);
  const window = entryListBounds({
    start: new Date(startedAt - BACKFILL_DAYS * DAY_MS).toISOString(),
    end: new Date(startedAt).toISOString(),
  });
  type Users = Parameters<typeof clockify.users.list>[0];
  type Entries = Parameters<typeof clockify.timeEntries.listForUser>[0];
  const listUsers = (request: Users) =>
    patient(() => clockify.users.list(request), fence);
  const listEntries = (request: Entries) =>
    patient(() => clockify.timeEntries.listForUser(request), fence);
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
        await fence();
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
