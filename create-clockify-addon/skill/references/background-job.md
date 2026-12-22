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

`ctx.clockify` in a job waits out a rate-limited read, including a report, which is a POST request. It waits as long as Clockify asks, at most `policy.addon.hintCap` milliseconds, checks the fence and sends the read again. After a failure that can pass, such as a 500, it sends a read again too. All repeats of a call share one budget of `policy.addon.waits`. Read both values from `@apet97/clockify115-sdk/behavior`. It never repeats a write itself: send each write with `writeOnce` from `@apet97/clockify-addon-sdk/define`. `npm run verify` rejects a write without it when Clockify applies each repeat, such as a new time entry (`E_BARE_WRITE`): a job runs again after an error. A `// bare-write: <reason>` comment accepts one whose repeat does no harm. Clockify's own rate-limit refusal (a 429 whose `message` is "Too many requests!" or "Too many requests") comes before the write is applied, so `writeOnce` sends that write again after the wait it names or 1 s doubling up to 10 s, at most 10 times, and `ctx.clockify` checks the fence before each resend; refused every time, it returns `rate-limited`, safe to send in a later pass. It also resends a request that never left the add-on. After a 429 with any other body, a 5xx or a lost answer, it reads back and returns `applied` or `unresolved` for a later pass to reconcile. To finish with every record right when writes stay unresolved, work in bounded passes: list the records, send each change still missing with `writeOnce`, list again and send only what is still missing. A fresh read decides each new write, so an update found missing is safe to send again; for a create, search for its marker first. Webhook and link handlers send each request once. Component page, action and view handlers call with the viewer's token: a read (GET or HEAD) answered 429 waits for the workspace pause and is sent again, at most twice; the transport never sends a write again, and `writeOnce` resends only after Clockify's own refusal.

The handler type is `JobHandler<"jobs.<id>">`.

- `fence`: Check ownership at this instant. The check and a later write cannot be atomic; use `fencedAtomic` for database writes. Throws `JobFenceError` with the reason `lost-lease`, `installation-removed`, `shutting-down` or `query-limit`.
- `writeFence`: Pass this hook to the Clockify bridge to check each transport write. It throws as `fence` does.
- `fencedAtomic`: Apply these statements to `db` in one transaction that also checks ownership. While this run owns the job, all commit and the rows of each statement return. Otherwise none commits and it throws `JobFenceError`.
- `processRow`: Send at most once for each row key. Use the stored marker for read-back. Rows past `maxConcurrentRows` wait in a queue of `maxQueuedRows`; a full queue rejects with `RangeError`.
- `releaseRow`: Reopen a `created` or `refused` row of this subject, so the next `processRow` with that key takes a new marker and sends once more. Use it only when the target is confirmed gone or the refusal was fixed. Returns false, and changes nothing, for a row that is missing, in progress, pending or `possibly-committed`. Throws as `fence` does.
- `subject`: The subject as this run started: its state, revision, generation and data.
- `db`: The SQL database that holds the job tables.
- `store`: Create, read and move subjects, and read their rows and receipts.
- `owner`: The lease owner ID of this run.
- `receiptId`: The ID of the receipt that stores this run's outcome.
- `settings`: The managed setting values. A field without a saved value has its declared value.
- `workspaceId`: The workspace ID from the verified Clockify token.
- `addonId`: The add-on ID from the verified Clockify token.
- `clockify`: The Clockify operations in `uses`, for this workspace. A component, a view and an action call with the viewer's token, and so with the viewer's rights. A webhook, a lifecycle hook, a job and a link page call with the installation token. `installed` and `deleted` have no client. Another operation throws `BridgeGuardError`.
- `storage`: JSON storage confined to this installation. Uninstall deletes it.
- `now`: The time in milliseconds since the epoch, on the add-on's clock (the `now` given to `instantiate`): the real time in production, Clockify's time under `checkInvariants` and the local host. Read the time here, not from `Date.now()` or `new Date()`, so that tests run the handler at the dates they choose. A reading of Clockify is as old as its request: to compare which state is newer, take the time before the read.
- `outside`: The services in `outside` of the spec, by ID, such as `ctx.outside.mail.fetch("/search", init)`. A job sends them messages with `ctx.deliver`. There is no other way to call a host outside Clockify. The generated context types them with `WithOutside`; without a declaration there is nothing to call.
- `variables`: The operator's values of `variables` in the spec, by name, checked at startup. Never log a secret one.
- `jobs`: Start this installation's declared jobs and read their subjects.
- `links`: Signed links to this installation's public link pages.
- `secrets`: The secrets of this installation that a person types or the add-on makes, encrypted at rest. Keep a signing secret, a bot token or a private address here, not in a table or in `storage`. Uninstall deletes them. A value that the operator sets for every installation is a variable, not one of these.
- `deliver`: Send one message to a service in `outside` of the spec, by its ID: `ctx.deliver("hook", { id, to, body })`. The kit stores the message before the first send, and sends the same text again when it is safe. Each call sends at most once and never waits, so call it for each message that is not final in every scheduled run. The decision `delivery.lostAnswer` in the spec says what happens after a lost answer. The generated context names the services with `WithOutside`; without a declaration there is nothing to send to.
- `progress`: Record how far this run has come. `jobs.progress(subjectId)` reads the latest report of the current run.
- `subjectId`: The subject ID given to `start`, a random UUID when it gave none, or the job name for a scheduled run.
- `kind`: The kind given to `start`, else the job's own kind.
- `data`: The data that `start` stored when it created the subject.
- `sleep`: Wait `ms` milliseconds on the add-on's clock (the `now` given to `instantiate`), checking the fence every ten seconds and at the end. Throws as `fence` does when the run loses its job. Pass it as `sleep` to the peer's `createClockifyLag`, so read-backs wait on the same clock.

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

## Set up the workspace at the installation

Clockify refuses the new installation token with 401 until the add-on has answered the installation, so a call in `lifecycle.installed` fails the installation. It accepts the token 1 to 2 ms after the answer (measured on 2026-12-22 with two installations).

Do the work in a job and name it in `start` of `installed`:

```json
{
  "lifecycle": {
    "installed": {
      "start": "setup"
    }
  },
  "jobs": {
    "setup": {
      "uses": ["tags.list", "tags.create"]
    }
  }
}
```

The hook then has no handler file. When the first call of the job comes before Clockify accepts the token, the SDK sends it again after 100 ms and then after longer pauses, for at most a minute. A missing scope ends the run at once, and the error names the scope.

The subject ID is the job ID: when Clockify sends the installation again, one run is open at a time, and a later installation runs the job again. So make it safe to repeat. When all places for jobs are taken, the installation is answered and the job starts when a place is free. A stopped process ends the run, and so does a Worker about [30 seconds after its answer](https://developers.cloudflare.com/workers/runtime-apis/context/#waituntil). The SDK starts the job again when the lease of the ended run is over, at most two minutes later: at the next event of this installation (a page, an action, a webhook or a link) or at the next check of the schedules, which runs every five minutes. The job needs no `every` for that.

A run that throws is tried again in the same way: first after about 5 minutes, then after pauses that double, at most once a day, until a run succeeds or the add-on is removed. A run that returns has finished the set-up, so throw when something is still missing, such as a write that `writeOnce` could not apply. After a missing scope or plan feature the next try comes a day later.

When the installation also stores something of its own, store it at the start of the job. Only a handler gets the payload of the installation. For that, leave out `start`, write the handler, and start the job in it with `ctx.jobs.start("setup", { subjectId: "setup" })`. The SDK does not start that run again when it fails or stops. So give the job `every` too: with `hour` it runs again an hour later.

The signed test starts each job and waits until it succeeds. The SDK repository's `examples/e2e` tests stop a job during a run and check the repair.
