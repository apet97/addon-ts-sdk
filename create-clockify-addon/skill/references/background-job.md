# Add a background job with recovery

Use a job for work that is too long for one request, or that runs on a schedule. Declare it in `jobs`. Start it with `start` of an action or an installation, with `ctx.jobs.start(id)`, or with `every`. Jobs need a SQL store. See the [job fields](spec.md#job).

```json
{
  "jobs": {
    "backfill": {
      "concurrency": "one-per-workspace",
      "uses": [
        "workspaces.get",
        "users.list",
        "timeEntries.listForUser",
        "timeEntries.get"
      ]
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

From the required-fields-audit example, `src/handlers/jobs.backfill.ts`. What it imports from `../lib/entries.js` is in `examples/required-fields-audit/src/lib/entries.ts` of the SDK repository.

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
  await ctx.fence();
  await ctx.storage.put("backfill", "finished", { at: ctx.now() });
  return { users, entries };
};
export default handler;
```

## Rules

- **Make each run safe to repeat.** Call `ctx.fence()` before each write outside the database. Write the rows of a page in one transaction. Give every loop, page walk and retry a named bound.
- **Send a new record with `ctx.processRow`**, such as an expense or an entry. It stores the row key and a marker before the send, and sends at most once for each key of one `subjectId`. Its `send` makes the create with `runWrite`. After a lost answer, its `readBack` looks for the record. `src/handlers/jobs.import.ts` of the shape `import` and of `examples/csv-time-import` shows this.
- **Send a change of a record with `writeOnce`** from `@apet97/clockify-addon-sdk/define`. `ctx.clockify` never repeats a write itself. `npm run verify` rejects a bare write when Clockify applies each repeat (`E_BARE_WRITE`), because a job runs again after an error. A `// bare-write: <reason>` comment accepts a write whose repeat does no harm. Another record with the same values, such as an entry with the same times, does not show that yours was sent.
- **Read the answer of `ctx.jobs.start`.** `--check` reports `E_START_UNREAD` when nobody reads it.

## A start that is refused

The `status` of `ctx.jobs.start` is `refused` while a run of the same `subjectId` is open. With `concurrency` `one-per-job` or `one-per-workspace`, any open run refuses it. That run can be past the data that your handler just changed. With `too-many-jobs` no run is open: other workspaces use all places of the process. Tell the person which of these it is and what happens next:

```ts
const started = await ctx.jobs.start("backfill");
if (started.status === "started")
  return { message: "Saved. The add-on reads the entries now." };
const open =
  started.reason === "already-running" ||
  started.reason === "open-subject-exists";
return {
  message: open
    ? "Saved. A run is open. Start it again when it has ended."
    : "Saved, but the add-on could not start to read the entries. Try again in a few minutes.",
};
```

When a change must reach the open run, count the changes in `ctx.storage`. The run reads the count before its first page and again as its last step, and does the work once more when the count differs.

## Rate limits, failures and lost runs

`ctx.clockify` in a job:

- waits out a rate-limited read, also a report, which is a POST: as long as Clockify asks, at most `policy.addon.hintCap` milliseconds
- checks the fence before it sends the read again
- sends a read again after a failure that can pass, such as a 500
- uses one budget of `policy.addon.waits` for all repeats of a call; read both values from `@apet97/clockify115-sdk/behavior`

`writeOnce`:

- sends a write again after the rate-limit refusal of Clockify (a 429 whose `message` is "Too many requests!" or "Too many requests"), which comes before the write is applied: after the wait that it names, or 1 s doubling up to 10 s, at most 10 times, with a fence check before each send; then it returns `rate-limited`, safe to send in a later pass
- sends a request again that never left the add-on
- when Clockify says no (a 4xx with its message), returns `refused` with that `message` at once: store it for the person
- reads back after a 429 with another body, a 5xx or a lost answer, and returns `applied` or `unresolved`

While writes stay `unresolved`, work in bounded passes: list the records, send each missing change with `writeOnce`, list again and send only what is still missing. A fresh read decides each new write, so an update that is missing is safe to send again. A new record does not go in such a pass: send it with `ctx.processRow`.

## Outside a job

Somebody waits for the answer: a person 25 s for a page, view, action or link, and Clockify 7 s for a webhook or a lifecycle call. The kit starts no wait that ends later:

- a read (GET or HEAD) that gets a 429 is sent again after the pause, at most twice, only when there is time, and never in a webhook, which Clockify sends again
- `writeOnce` returns `rate-limited`, `not-sent` or `unresolved` at once

In a page or an action, throw `result.error`: the kit answers how much is saved and when to try again.

The SDK keeps a lease on each run. If the process stops, the run is interrupted when its lease expires, and the job can start again. On Node, a start that the lease refuses runs once more right after it expires. On a Worker, start the job again: only a job with `every` runs again by itself, at its next period.

To set up the workspace when the add-on is installed, read `installation-job.md`.

The handler type is `JobHandler<"jobs.<id>">`. `ctx` has `fence`, `writeFence`, `fencedAtomic`, `processRow`, `releaseRow`, `subject`, `db`, `store`, `owner`, `receiptId`, `settings`, `workspaceId`, `addonId`, `clockify`, `storage`, `now`, `outside`, `variables`, `jobs`, `links`, `secrets`, `deliver`, `progress`, `subjectId`, `kind`, `data`, `sleep`. `context.md` says what each of them is.

The signed test starts each job and waits until it succeeds. The `examples/e2e` tests of the SDK repository stop a job during a run and check the repair.
