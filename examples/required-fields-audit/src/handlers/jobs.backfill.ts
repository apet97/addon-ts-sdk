import { policy } from "@apet97/clockify115-sdk/behavior";
import { entriesStartingIn } from "@apet97/clockify115-sdk/dates";
import { iterPages, type IterOptions } from "@apet97/clockify115-sdk/iter";
import { requiredEntryFields } from "@apet97/clockify115-sdk/timer";
import type { JobHandler } from "../generated/handlers.js";
import {
  database,
  forget,
  readEntry,
  recordEntry,
  unlisted,
} from "../lib/entries.js";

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
  const startedAt = ctx.now();
  const db = database(ctx.db);
  const { clockify } = ctx;
  const { workspaceSettings } = await clockify.workspaces.get();
  const required = requiredEntryFields(workspaceSettings);
  // The entries that start in the last BACKFILL_DAYS days. Clockify reads the bounds of an entry list as wall-clock
  // time in the installing user's time zone, so entriesStartingIn asks for a wider span and keeps these entries.
  const window = {
    start: new Date(startedAt - BACKFILL_DAYS * DAY_MS).toISOString(),
    end: new Date(startedAt).toISOString(),
  };
  type Users = Parameters<typeof clockify.users.list>[0];
  const listUsers = (request: Users) => clockify.users.list(request);
  let users = 0;
  let entries = 0;
  let batch: ReturnType<typeof recordEntry>[] = [];
  /** Write the rows read so far in one transaction. */
  const store = async () => {
    if (!batch.length) return;
    await ctx.fence();
    await db.atomic(batch);
    entries += batch.length;
    batch = [];
  };
  for await (const userPage of iterPages(
    listUsers,
    { status: "ALL", "include-roles": false },
    complete,
  )) {
    for (const user of userPage.items) {
      users++;
      for await (const entry of entriesStartingIn(
        clockify.timeEntries,
        user.id,
        window,
        complete,
      )) {
        batch.push(
          recordEntry(
            ctx.workspaceId,
            required,
            { ...entry, userId: user.id },
            { kind: "listed", startedAt },
          ),
        );
        if (batch.length === PAGE_SIZE) await store();
      }
      await store();
      // A deletion between two page reads moves an entry to a page that was already read, so read each missing entry.
      for (const known of await unlisted(
        db,
        ctx.workspaceId,
        user.id,
        window,
        startedAt,
      )) {
        const entry = await readEntry(
          () => clockify.timeEntries.get({ timeEntryId: known.id }),
          known,
        );
        await ctx.fence();
        await db.atomic([
          entry
            ? recordEntry(ctx.workspaceId, required, entry, {
                kind: "listed",
                startedAt,
              })
            : forget(ctx.workspaceId, known.id, startedAt),
        ]);
      }
    }
  }
  await ctx.fence();
  await ctx.storage.put("backfill", "finished", { at: ctx.now() });
  return { users, entries };
};
export default handler;
