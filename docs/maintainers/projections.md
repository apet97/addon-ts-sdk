# Projections

A projection is a local copy of Clockify records that the kit keeps correct. An add-on declares the copy. The kit owns
the table, the webhook, the order of changes, the reconcile job and the deletes. The add-on reads the table and
computes its own values from it.

Status: the kit part is built. `addon-sdk/src/define/projection-rules.ts` holds the pure rules and
`addon-sdk/src/define/projections.ts` holds the storage, the webhook application, the reconcile and the read API.
`addon-sdk/tests/projections.test.ts` tests them. The invariant is built in `addon-sdk/src/testing/projections.ts`,
and `addon-sdk/tests/projection-invariant.test.ts` tests it. The creator part is built too:
[The creator](#the-creator) says what it does, and `addon-sdk/tests/creator-projections.test.ts` tests it. The three
examples come next: [what the design implies for them](#what-changes-next) is at the end.

## The declaration

In `addon.spec.json`:

```json
"projections": {
  "entries": {
    "source": "timeEntries",
    "fields": ["projectId", "billable"],
    "running": true,
    "since": { "days": 62 },
    "changed": { "uses": [] },
    "reconciled": { "uses": ["workspaces.get", "reports.detailed"] }
  }
}
```

It compiles to this TypeScript:

```ts
export const entries = defineProjection({
  name: "entries",
  source: "timeEntries",
  fields: ["projectId", "billable"],
  running: true,
  since: { days: 62 },
});

defineAddon({
  store: "sqlite",
  projections: [entries.with({ changed: { uses: [], handler }, reconciled: { uses: [...], handler } })],
});

const rows = await entries.rows(ctx, { startedFrom, startedBefore, where: { projectId: ids } });
```

| Part | Meaning |
| --- | --- |
| `name` | The projection name and the table name. Lower-case letters, digits and `_`. |
| `source` | `"timeEntries"`. It is the only source in the first version. |
| `fields` | Columns to keep besides the fixed ones: `projectId`, `taskId`, `billable`, `description`. |
| `running` | `true` keeps a running timer as a row without an end. `false` keeps finished entries only. |
| `since` | Keep entries that started in the last `days` days. Without it, keep every entry. |
| `changed` | Optional add-on code that runs after each webhook delivery, with the row before and after. |
| `reconciled` | Optional add-on code that runs in the reconcile job after each complete reconcile. |

The sketch in the brief had `scope` and `key`. `since` is the scope. There is no `key`: a time entry has one identity,
its `id` (`spec/model/resources/timeEntry.json`, `identity`).

The declaration adds these parts to the add-on. The add-on declares none of them.

- Six webhook subscriptions, one path each (`/projections/<name>/<event>`): `NEW_TIME_ENTRY`, `NEW_TIMER_STARTED`,
  `TIMER_STOPPED`, `TIME_ENTRY_UPDATED`, `TIME_ENTRY_DELETED`, `TIME_ENTRY_RESTORED`. They use `timeEntries.get`.
- One job, `projection.<name>`, that runs each hour for each installation. It uses `users.list` and
  `timeEntries.listForUser`. `ctx.jobs.start(entries.job)` starts it by hand.
- One table and its migration.

An add-on with a projection does not subscribe to these six events itself: `defineAddon` refuses that. It reacts in
`changed`. `defineAddon` takes one projection in this version. Each call of `with` adds to the handlers of the one
before.

## The table

```sql
CREATE TABLE entries (
  workspace_id TEXT NOT NULL,
  id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  started_at BIGINT NOT NULL,   -- epoch milliseconds
  ended_at BIGINT,              -- NULL while the timer runs
  project_id TEXT,              -- one column for each declared field
  billable INTEGER NOT NULL,
  observed_at BIGINT NOT NULL,  -- when the kit started the read that gave this row
  gone INTEGER NOT NULL,        -- 1 marks a deleted entry (a tombstone)
  PRIMARY KEY (workspace_id, id)
)
```

Two indexes follow: `(workspace_id, user_id)` and `(workspace_id, started_at)`.

- The kit runs the migration at startup, before the add-on's own migrations, in the namespace
  `addon:<key>:projection:<name>`. An add-on migration can add an index to the table.
- An add-on's migration can copy the rows of an older table of its own into it, with `observed_at` of the old row or 0.
  `user_id` can be `''` when the old table did not keep the user. The next reconcile sets it, and deletes the row
  when no user's list has the entry.
- The table has `workspace_id`, so uninstall deletes its rows as it does for every add-on table.
- `entries.rows(ctx, filter)` never returns a tombstone. Add-on SQL on the table must say `gone = 0`. The examples
  say `state <> 'deleted'` today, so this is not a new duty.

## The version rule

**What Clockify gives.** A time-entry delivery is the record itself, with no envelope. The record has no version and no
change time, in a delivery (`wrapper/tests/fixtures/webhook-events/new-time-entry.json`, recorded), in
`timeEntries.get` or in a list row (`TimeEntryWithRatesDtoV1`). The only `updatedAt` in a delivery belongs to the
nested project. The `Idempotency-Key` header is new for each attempt, so it names an attempt, not an event
(`docs/api-behavior.md`, measured 2026-12-19). No header gives an event time or a sequence. A refused delivery comes
again after about 1, 11 and 31 minutes, so an old delivery can arrive after a newer one.

**What follows.** A payload cannot be ordered, so the kit never stores a payload. Each of the three inputs becomes an
*observation*: what a read returned, and `at`, the add-on's clock when the kit started that read.

| Input | The kit does | Observation |
| --- | --- | --- |
| Webhook payload of `TIME_ENTRY_DELETED` | Takes `id`. It does not read the entry. | Absent. `at` is the clock when the delivery is handled. |
| Webhook payload of another event | Takes `id`. Reads the entry with `timeEntries.get`. | See the next three rows. |
| Fetched entity | Parses it. | Present, with the row. Absent when the entry is out of scope. |
| Fetch refused, and a later attempt cannot pass | Nothing. | None: nothing is written. The next reconcile decides. |
| Fetch failed, and a later attempt can pass (a 429, a 5xx, no answer) | Fails the delivery. | None. Clockify sends the delivery again. |
| List row of a complete list | Parses it. | Present. A stored row that the list does not have: absent. |

A delete is the one event that the kit takes from the payload. No recording shows what Clockify answers for the read
of a deleted entry, and the twin refuses that read (HTTP 501, `emulator_unknown`, `testkit/emulator.mjs`). A delete
also needs no field of the record.

One pure function decides each write (`decide` in `projection-rules.ts`):

1. An observation older than the stored one changes nothing.
2. A present observation that equals the stored row changes nothing.
3. Another present observation replaces the row, or a tombstone.
4. An absent observation turns a row into a tombstone. With nothing stored, it stores a tombstone.

The shell writes the decision with a compare-and-set on the stored `observed_at` and `gone`. When another writer was
faster, a delivery reads the table and decides again, at most three times. A reconcile leaves that row to the next
run.

- **Reordering.** Every delivery but a delete reads the entry as it is now. The order of those deliveries does not
  matter. A delete has no read to order it by: see [Delete and restore](#delete-and-restore).
- **Repeats.** The same delivery twice gives the same read. Rule 2 makes the second one write nothing.
- **Two reads at the same time.** The one that started later wins (rule 1). Two reads that overlap can still be
  stored in the wrong order, because Clockify gives nothing better than the add-on's clock. Of two reads in the same
  millisecond, the one written last wins. The next reconcile repairs both. Processes with different clocks widen
  this window.
- **"Not found" on a new entry.** A read just after a create can answer "not found" (17 of about 6,600 reads,
  `docs/api-behavior.md`, lag after a write). So a refused read proves nothing. The kit writes nothing, and the next
  reconcile adds the entry.

The examples use two more rules that this design drops. Their `version()` text is rule 2. Their 15-minute "a webhook
row wins over a report row" window exists because they reconcile from a report. The kit reconciles from the entry
list, so `observed_at` alone orders a webhook and a list row.

## Delete and restore

- A delete keeps a tombstone: the row with `gone = 1` and the time of the delivery. A reconcile that listed the entry
  before the delete has an older `at`, so it cannot bring the entry back (rule 1). So does a delivery whose read
  started before the delete.
- A restore is a present observation that is newer than the tombstone. It replaces it (rule 3).
- A late delivery for a deleted entry reads the entry. Clockify refuses the read, so nothing is written.
- A late `TIME_ENTRY_DELETED` for a restored entry stores a tombstone, because a delete carries nothing to order it
  by. The row is absent until the next reconcile, which lists the entry and stores it again. This is the one case
  where a delivery makes the table wrong. It needs a delete that Clockify sends again after the user restored the
  entry.
- Each complete reconcile deletes the tombstones that are older than its start.
- A tombstone of an entry that the table never held has no user and no start. A listed entry of any user replaces
  it.

## Running timers

With `running: true` a running timer is a row with `ended_at` NULL. `TIMER_STOPPED` reads the entry and stores its
end. The entry list returns a running timer, so the reconcile needs no `timeEntries.listInProgress`. With
`running: false` a running timer is out of scope: an absent observation.

## The reconcile job

For each user of `users.list` (every status):

1. Take `at`. List the user's entries from the start of the window with `COMPLETE_LIST`. A failed page, a partial
   page, a repeated page and a list past 200,000 rows throw. The window bound is 14 hours wider than `since`, because
   Clockify reads it in the installing user's time zone.
2. Only after the whole list arrived: decide each listed entry and each stored row of that user, and write the
   changes in transactions that check the job's ownership (`fencedAtomic`).

After every user: delete the tombstones that are older than the start of the run, and the rows that started before
the window. Then run `reconciled`.

- **A failed or short page** ends the run as failed. The rows of that user are not changed, nothing is deleted for
  later users, and no tombstone is pruned. Earlier users keep their changes: each came from a complete list.
- **The first run is the backfill.** It starts at the first schedule tick after `INSTALLED`.
- **Cost:** one request for each 200 users, and for each user one request for each 200 entries in the window, each
  hour. Without `since` this is the whole history each hour.
- A rerun starts at the first user. It writes only rows that differ.

## What the add-on still writes

- **Derived values.** "Spent this month", a pace, a total: the add-on computes them from `rows()` or with SQL.
- **Narrower scope.** The table holds every project's entries in the window. An add-on that needs one project filters.
- **Money.** An entry row has no amount. The add-on reads report totals in `reconciled`, as the examples do today.
- **Reactions.** `changed(ctx, { before, after })` runs after each delivery, when the table is already right.
  `ctx.event` and `ctx.payload` are the delivery. It also runs for a repeat, so it must be safe to run twice.
  `reconciled(ctx, { users, entries, corrected })` runs inside the job.

## The invariant every projection gets

`checkInvariants` adds one rule for each declared projection, with no test code in the add-on. Its name is
`INVARIANT_PROJECTION`. After the steps and the add-on's own `settle`, the harness makes the world quiet: it drops the
faults that are still queued and runs the schedules until each projection job succeeds. Then it compares `rows()` with
the twin's entries: no row that the twin does not have, no row with another value, no missing entry of the window. The
harness computes the expected row from the twin's record with its own code, not with the kit's parser. It does not
compare an entry of a user who left the workspace. The add-on's own settled rules come after this, so they read a table
that is right.

The test of the rule uses an add-on that only declares a projection. A switch in the test plants two bugs in `decide`
(deletes dropped, an old version wins). The rule catches both, and the kit without a planted bug passes.

**A limit that the rule showed.** The twin's `partial-page` fault returns a short page with `Last-Page: false` and
loses the rows after it. Clockify also sends short middle pages that lose nothing, so no check of a page can tell
the two apart (`docs/api-behavior.md`, "Page integrity"). A reconcile that gets such a list marks the lost entries as
deleted. The next reconcile stores them again. A row that moves to an earlier page during the walk, because another
entry was deleted, has the same effect. So "never delete from an incomplete list" holds for each failure that the
list reports, and not for one that it cannot see. This is why the harness drops queued faults before the last
reconcile. A remedy is in [Out of scope](#out-of-scope-for-the-first-version).

## Out of scope for the first version

| Not in v1 | Reason |
| --- | --- |
| Sources other than time entries | The three examples keep entries. `source` leaves room for projects and tasks. |
| A scope by project or client | The projects come from add-on data that changes. A static declaration cannot name them. |
| Reconcile from the detailed report | It needs a second parser and the 15-minute rule. It would cost fewer requests. |
| Amounts for each entry | A role can hide rates. Report totals are the authority. |
| `tagIds` and custom fields | They need a second table. No example reads them. |
| A change of `fields` after release | Give the projection a new name. The next reconcile fills its table, and an add-on migration drops the old one with `DROP TABLE IF EXISTS`. An `ALTER TABLE` in an add-on migration fails on a new database, where the kit has already made the table with the new column. |
| A resumable reconcile | A rerun writes only differences, so only list requests repeat. |
| Entries of a user who left the workspace | `users.list` does not name the user, so no list can confirm the rows. They stay as last seen. Not measured. |
| `TIME_ENTRY_SPLIT` | Its payload is not recorded. The reconcile adds the new half. |
| A second proof before a reconcile deletes | A stored entry that a list does not have could be read again (`timeEntries.getMultipleTimeEntries` leaves unknown IDs out), or deleted only after two lists agree. Neither is measured for an add-on token. |
| A read that confirms a delete delivery | No recording shows the read of a deleted entry, and the twin refuses it. |

## The examples, case by case

| Case | Example | Result |
| --- | --- | --- |
| Create, update, stop: store the entry | all three | Declaration. |
| Delete: keep a tombstone | retainer-pace, budget-alerts | Declaration. |
| Delete: remove the row | time-ledger | Declaration. `rows()` hides the tombstone. |
| Restore | retainer-pace, budget-alerts | Declaration. time-ledger does not subscribe to it today and gains it. |
| A delete delivery that comes again after the restore | none handles it today | Not handled by the delivery: a delete carries nothing to order it by. The next reconcile stores the entry again. |
| Repeated delivery (`mode: once`, payload hash) | all three | Declaration. The read makes a repeat harmless. |
| Old delivery after a new one | all three | Declaration. time-ledger stores the payload today and waits for its reconcile. |
| Webhook row against reconcile row (15-minute window) | retainer-pace, budget-alerts | Declaration: `observed_at`. The window goes. |
| Running timer as a row | retainer-pace, budget-alerts | Declaration: `running: true`. |
| Finished entries only | time-ledger | Declaration: `running: false`. |
| Running timers through `listInProgress` | retainer-pace, budget-alerts | Declaration. The entry list returns them. |
| Never delete from an incomplete list | all three | Declaration. |
| Prune old entries | retainer-pace (`KEEP_ENTRIES_MS`) | Declaration: `since`. |
| Prune before the budget period | budget-alerts | Add-on code: it filters by `started_at`. A budget that never resets needs no `since`. |
| Keep only budgeted or retained projects | budget-alerts, retainer-pace | Add-on code: a filter. The table holds more rows than today. |
| Entries by client | retainer-pace | Add-on code: it keeps `project_clients` in `changed` (from `payload.project`) and filters. |
| Hours used, pace, rounding | retainer-pace | Add-on code on `rows()`. |
| Thresholds and alerts after a change | budget-alerts | Add-on code in `changed`, with `before.projectId` and `after.projectId`. |
| Money spent, hidden or mixed amounts | retainer-pace, budget-alerts | Not handled. Add-on code in `reconciled` keeps the report totals request. |
| Count of corrected rows | retainer-pace | Declaration: `corrected` in the job result and in `reconciled`. |
| Workspace totals | time-ledger | Add-on code: a `SUM` over the table. The `ledger_totals` table goes. |
| Shortest entry to keep (a setting) | time-ledger | Add-on code: a filter in the query. The table keeps short entries. |
| `minutes` column | time-ledger | Add-on code: computed in the query. |
| Backfill that an admin starts, with progress | time-ledger | Declaration: the job reports progress for each user. |
| Backfill that resumes at the last user | time-ledger | Not handled: see "A resumable reconcile". |
| A user's entries with no time window | time-ledger | Declaration: no `since`. |

## Duplication this removes

Measured at commit `411c935`; the three examples have not changed since.

| File | Lines | What |
| --- | --- | --- |
| `retainer-pace/src/handlers/jobs.reconcile.ts` | 36-49, 153-210, 220-238, 278-283 (97) | Page options, truth map and ledger diff, running timers, prune |
| `retainer-pace/src/handlers/webhooks.entries.ts` | 6-58 (53) | `OBSERVE`, `observe`, the upsert |
| `retainer-pace/src/lib/retainers.ts` | 71-87 (17) | `Observed`, `version()` |
| `budget-alerts/src/handlers/jobs.recompute.ts` | 38-49, 164-214, 233-252, 282-288, 292-295 (94) | The same four blocks |
| `budget-alerts/src/handlers/webhooks.entries.ts` | 15-79 (65) | `OBSERVE`, `observe`, the read before and the upsert |
| `budget-alerts/src/lib/budgets.ts` | 115-123, 157-165 (18) | `Observed`, `version()` |
| `time-ledger/src/lib/sync.ts` | 1-68 (68) | The user and entry walks |
| `time-ledger/src/lib/ledger.ts` | 37-49, 86-159 (87) | `finished`, `record`, `remove`, `replaceUser` |
| `time-ledger/src/handlers/` | `jobs.reconcile.ts` (19), `jobs.backfill.ts` (34), `webhooks.entries.ts` (14) | The three handlers |

That is 532 lines: 167 in retainer-pace, 177 in budget-alerts and 188 in time-ledger without its backfill job (222 with
it). The entry walk of the report (`report()` at `jobs.reconcile.ts:91-110`, `finished()` at `jobs.recompute.ts:93-123`)
also goes, but its totals request stays, so it is not counted.

Two shared blocks stay, because they are not about the copy: the currency mapping with `reportAmounts`
(`jobs.reconcile.ts:54-67`, `jobs.recompute.ts:143-152`) and `localDay` (`periods.ts:101-108`, `budgets.ts:185-192`).

## The creator

The `projections` block of `addon.spec.json` is the whole declaration. From it the creator:

1. Refuses the `memory` store, a second projection, an own webhook on one of the six events, and a migration that
   creates a table with the projection's name.
2. Writes `src/generated/projections.ts`, which handlers import to read the copy, and passes the projection to
   `defineAddon` in `src/generated/addon.ts`. The kit makes the table, the webhooks and the job at run time, so the
   project holds no migration or webhook for them.
3. Writes `src/handlers/projections.<name>.changed.ts` and `.reconciled.ts` when the block declares them, with their
   context and input types.
4. Computes the scopes from the projection's `uses`, the operations that the kit itself calls. The walk over the
   handlers counts them as called, so `--check` and `--ready` do not report `TIME_ENTRY_READ` and `USER_READ` as unused.
5. Writes `tests/projections.test.ts`. It runs `checkInvariants` with `timeEntrySteps` and `timeEntryFaults`, so the
   projection's rule runs without a line of test code.
6. Lists the projection, its operations and its table in the workflow's proposal.

## What changes next

Examples:

1. retainer-pace: replace `entries`, its webhook and the ledger part of `reconcile` with a projection
   (`projectId`, `running`, `since` of 2 x `MAX_PERIOD_DAYS`). Keep `project_clients` in `changed` and the report
   totals in `reconciled`. `uses` loses `timeEntries.listInProgress` and gains `users.list` and
   `timeEntries.listForUser`.
2. budget-alerts: the same, with `billable`. `evaluate` reads `ended_at` and `gone` in place of `seconds` and `state`.
3. time-ledger: a projection with `running: false` and no `since`. Totals become a query. Decide whether the
   example still shows a resumable job: the projection does not need one.
