# Add a background job with recovery

Declare the job in `jobs`. Start it from an action with `start`, from `ctx.jobs.start(id)`, or with `every`. The SDK keeps a lease on each run. If the process stops during a run, the SDK marks the run as interrupted when the add-on starts again, and the job can start again. Jobs need a SQL store. See the [job fields](spec.md#job).

```json
{
  "jobs": {
    "backfill": {
      "concurrency": "one-per-workspace",
      "uses": ["workspaces.get", "users.list", "timeEntries.listForUser"]
    }
  },
  "actions": {
    "backfill": {
      "start": "backfill"
    }
  }
}
```

Make each run safe to repeat. Call `ctx.fence()` before each write outside the database, write the rows of a page in one transaction, and give every loop, page walk and retry a named bound.

The handler type is `JobHandler<"jobs.<id>">`.

- `fence`: Check ownership at this instant. The check and an external write cannot be atomic. Throws `JobFenceError` with the reason `lost-lease`, `installation-removed` or `shutting-down`.
- `writeFence`: Pass this hook to the Clockify bridge to check each transport write. It throws as `fence` does.
- `processRow`: Send at most once for each row key. Use the stored marker for read-back. Rows past `maxConcurrentRows` wait in a queue of `maxQueuedRows`; a full queue rejects with `RangeError`.
- `subject`: The subject as this run started: its state, revision, generation and data.
- `db`: The SQL database that holds the job tables.
- `store`: Create, read and move subjects, and read their rows and receipts.
- `owner`: The lease owner ID of this run.
- `receiptId`: The ID of the receipt that stores this run's outcome.
- `settings`: The managed setting values. A field without a saved value has its declared value.
- `workspaceId`: The workspace ID from the verified Clockify token.
- `addonId`: The add-on ID from the verified Clockify token.
- `clockify`: The Clockify operations in `uses`, for this workspace. A component calls with the viewer's token, other handlers with the installation token. Another operation throws `BridgeGuardError`.
- `jobs`: Start this installation's declared jobs and read their subjects.
- `links`: Signed links to this installation's public link pages.
- `subjectId`: The subject ID given to `start`, a random UUID when it gave none, or the job name for a scheduled run.
- `kind`: The kind given to `start`, else the job's own kind.
- `data`: The data that `start` stored when it created the subject.

From the required-fields-audit example, `src/handlers/jobs.backfill.ts`:

```ts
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
```

From the required-fields-audit example, `src/lib/clockify.ts`:

```ts
import { setTimeout as delay } from "node:timers/promises";
import { classifyClockifyFailure } from "@apet97/clockify-addon-sdk/clockify115";

/** The most waits for one read before a rate limit ends the job. */
export const RATE_LIMIT_WAITS = 5;
const DEFAULT_RATE_LIMIT_WAIT_MS = 1_000;
const MAX_RATE_LIMIT_WAIT_MS = 30_000;

/** Repeat a read that Clockify rate limited after the wait it asks for. The bridge itself never repeats a request. */
export async function patient<T>(
  read: () => PromiseLike<T>,
  fence: () => Promise<unknown>,
): Promise<T> {
  for (let waits = 0; ; waits++) {
    try {
      return await read();
    } catch (error) {
      const failure = await classifyClockifyFailure(error);
      if (failure.kind !== "rate-limited" || waits === RATE_LIMIT_WAITS)
        throw error;
      await delay(
        Math.min(
          failure.retryAfterMs ?? DEFAULT_RATE_LIMIT_WAIT_MS,
          MAX_RATE_LIMIT_WAIT_MS,
        ),
      );
      await fence();
    }
  }
}
```

The signed test starts each job and, on Node SQL stores, waits until it succeeds. The SDK repository's `examples/e2e` tests stop a job during a run and check the repair.
