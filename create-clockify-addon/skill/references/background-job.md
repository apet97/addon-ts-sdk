# Add a background job with recovery

Declare the job in `jobs`. Start it from an action or an installation with `start`, from `ctx.jobs.start(id)`, or with `every`. The SDK keeps a lease on each run. If the process stops during a run, the run is interrupted when its lease expires, and the job can start again. A start refused while that lease lasts tries once more right after it expires. Jobs need a SQL store. See the [job fields](spec.md#job).

```json
{
  "jobs": {
    "backfill": {
      "concurrency": "one-per-workspace",
      "uses": ["workspaces.get", "users.list", "timeEntries.listForUser"]
    }
  },
  "components": {
    "panel": {
      "type": "sidebar",
      "accessLevel": "ADMINS",
      "actions": {
        "backfill": {
          "start": "backfill"
        }
      }
    }
  }
}
```

To set up the workspace when the add-on is installed, read `installation-job.md`.

Read the answer of `ctx.jobs.start`. Its `status` is `refused` while a run of the same `subjectId` is open. For a job with the `concurrency` `one-per-job` or `one-per-workspace`, any open run refuses it. That run can be past the data that your handler has just changed, so tell the person what happens next:

```ts
const started = await ctx.jobs.start("backfill");
return {
  message:
    started.status === "started"
      ? "Saved. The add-on reads the entries now."
      : "Saved. A run is open. Start it again when it has ended.",
};
```

When a change must reach the open run, count the changes in `ctx.storage`. The run reads the count before its first page and again as its last step, and does the work once more when the count is another one. `--check` reports `E_START_UNREAD` for a start that a run can refuse and whose answer nobody reads.

Make each run safe to repeat. Call `ctx.fence()` before each write outside the database, write the rows of a page in one transaction, and give every loop, page walk and retry a named bound.

`ctx.clockify` in a job waits out a rate-limited read, including a report, which is a POST request. It waits as long as Clockify asks, at most `policy.addon.hintCap` milliseconds, checks the fence and sends the read again. After a failure that can pass, such as a 500, it sends a read again too. All repeats of a call share one budget of `policy.addon.waits`. Read both values from `@apet97/clockify115-sdk/behavior`. It never repeats a write itself: send each write with `writeOnce` from `@apet97/clockify-addon-sdk/define`. `npm run verify` rejects a write without it when Clockify applies each repeat, such as a new time entry (`E_BARE_WRITE`): a job runs again after an error. A `// bare-write: <reason>` comment accepts one whose repeat does no harm. Clockify's own rate-limit refusal (a 429 whose `message` is "Too many requests!" or "Too many requests") comes before the write is applied, so `writeOnce` sends that write again after the wait it names or 1 s doubling up to 10 s, at most 10 times, and `ctx.clockify` checks the fence before each resend; refused every time, it returns `rate-limited`, safe to send in a later pass. It also resends a request that never left the add-on. When Clockify says no (a 4xx with its message), it returns `refused` with that `message` at once: store it for the person. After a 429 with any other body, a 5xx or a lost answer, it reads back and returns `applied` or `unresolved` for a later pass to reconcile. To finish with every record right when writes stay unresolved, work in bounded passes: list the records, send each change still missing with `writeOnce`, list again and send only what is still missing. A fresh read decides each new write, so an update found missing is safe to send again; for a create, search for its marker first. Outside a job somebody waits for the answer: a person 25 s for a page, view, action or link, Clockify 7 s for a webhook or a lifecycle call. There the kit starts no wait that ends later: a read (GET or HEAD) answered 429 is sent again after the pause, at most twice, only when there is time for it and never in a webhook, which Clockify sends again; and `writeOnce` returns `rate-limited`, `not-sent` or `unresolved` at once. Throw `result.error` in a page or an action, and the kit answers how much is saved and when to try again.

The handler type is `JobHandler<"jobs.<id>">`. `ctx` has `fence`, `writeFence`, `fencedAtomic`, `processRow`, `releaseRow`, `subject`, `db`, `store`, `owner`, `receiptId`, `settings`, `workspaceId`, `addonId`, `clockify`, `storage`, `now`, `outside`, `variables`, `jobs`, `links`, `secrets`, `deliver`, `progress`, `subjectId`, `kind`, `data`, `sleep`. `context.md` says what each of them is.

From the required-fields-audit example, `src/handlers/jobs.backfill.ts`:

```ts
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
  return { users, entries };
};
export default handler;
```

The signed test starts each job and waits until it succeeds. The SDK repository's `examples/e2e` tests stop a job during a run and check the repair.
