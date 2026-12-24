# Projections

A projection is a local copy of Clockify records that the kit keeps correct. An add-on declares the copy. The kit owns
the table, the webhook, the order of changes, the reconcile job and the deletes. The add-on reads the table and
computes its own values from it.

Status: the kit part is built. `addon-sdk/src/define/projection-rules.ts` holds the pure rules and
`addon-sdk/src/define/projections.ts` holds the storage, the webhook application, the reconcile and the read API.
`addon-sdk/tests/projections.test.ts` tests them. The invariant is built in `addon-sdk/src/testing/projections.ts`,
and `addon-sdk/tests/projection-invariant.test.ts` tests it. The creator part is built too:
[The creator](#the-creator) says what it does, and `addon-sdk/tests/creator-projections.test.ts` tests it. The examples
`time-ledger`, `retainer-pace` and `budget-alerts` use it: [what they lost](#duplication-this-removed).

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
| `name` | The projection name and the table name. Lower-case letters, digits and `_`. A word that SQLite or PostgreSQL reserves, such as `order`, is refused. |
| `source` | `"timeEntries"`. It is the only source in the first version. |
| `fields` | Columns to keep besides the fixed ones: `projectId`, `taskId`, `billable`, `description`. |
| `running` | `true` keeps a running timer as a row without an end. `false` keeps finished entries only. |
| `since` | Keep entries that started in the last `days` days. Without it, keep every entry. |
| `changed` | Optional add-on code that runs after each webhook delivery, with the row before and after. |
| `reconciled` | Optional add-on code that runs in the reconcile job after each complete reconcile. |

The sketch in the brief had `scope` and `key`. `since` is the scope. There is no `key`: a time entry has one identity,
its `id` (`spec/model/resources/timeEntry.json`, `identity`).

The declaration adds these parts to the add-on. The add-on declares none of them.

- Five webhook subscriptions, one path each (`/projections/<name>/<event>`): `NEW_TIME_ENTRY`, `NEW_TIMER_STARTED`,
  `TIMER_STOPPED`, `TIME_ENTRY_UPDATED`, `TIME_ENTRY_DELETED`. They use `timeEntries.get`. `TIME_ENTRY_SPLIT` and
  `TIME_ENTRY_RESTORED` would add nothing: a split sends `TIME_ENTRY_UPDATED` for its first part and `NEW_TIME_ENTRY`
  for its second, and an undone deletion sends `NEW_TIME_ENTRY` with the old ID.
- One job, `projection.<name>`, that runs each hour for each installation. It uses `users.list` and
  `timeEntries.listForUser`, and `timeEntries.get` for a row that no list has. `ctx.jobs.start(entries.job)` starts it
  by hand.
- One table and its migration.

An add-on with a projection does not subscribe to these events itself: `defineAddon` refuses that. It reacts in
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
  `user_id` can be `''` when the old table did not keep the user. The next reconcile sets it. When no user's list has
  the entry, it reads the entry by its ID and deletes the row only when Clockify does not find it.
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
| Webhook payload | Takes `id`. Reads the entry with `timeEntries.get` inside `currentRecord`. | See the next rows. |
| Fetched entity | Parses it. | Present, with the row. Absent when the entry is out of scope. |
| The fetch answers "not found", and `currentRecord` says that the entry is gone | Marks the entry deleted. | Absent. |
| The fetch answers "not found" about an entry that may be new | Fails the delivery. | None. Clockify sends the delivery again. |
| The fetch fails for any other reason, such as a 401, a 429, a 5xx or no answer | Fails the delivery. | None. Clockify sends the delivery again. |
| List row of a complete list | Parses it. | Present. |
| Stored row that a complete list does not have | Reads the entry by its ID. | Absent when Clockify does not find it, else present. |

`currentRecord` in `addon-sdk/src/define/deliveries.ts` decides when a record is gone, for a projection as for every
other webhook handler. The projection has no rule of its own. "Not found" is a 404, or a 400 whose message says that the
record does not belong to the workspace. The 400 is the recorded answer for a deleted entry: Clockify gave it to all 100
reads after a deletion, the first one at once (`spec/evidence/recordings/lag-entries*.json`). Every other refusal says
nothing about the entry.

One pure function decides each write (`decide` in `projection-rules.ts`):

1. An observation older than the stored one changes nothing.
2. An observation that finds the stored row or tombstone right changes only its `observed_at`.
3. Another present observation replaces the row, or a tombstone.
4. An absent observation turns a row into a tombstone. With nothing stored, it stores a tombstone.

The shell writes the decision with a compare-and-set on the stored `observed_at` and `gone`. When another writer was
faster, a delivery reads the table and decides again, at most three times. A reconcile leaves that row to the next run.
A row is added only while the add-on is installed, so a delivery that an uninstall overtakes leaves nothing behind. A
reconcile does not write the new `observed_at` of rule 2, because that is one write for each entry and hour. So a
delivery whose read started before the list and ends after it can still store an older value until the next run.

- **Reordering.** The deliveries about one entry run one after another, and each reads the entry as it is now. So their
  order does not matter.
- **Repeats.** The same delivery twice gives the same read. Rule 2 keeps the row.
- **Two reads at the same time.** A reconcile can list an entry while a delivery reads it. The read that started later
  wins (rule 1). Two reads that overlap can still be stored in the wrong order, because Clockify gives nothing better
  than the add-on's clock. Of two reads in the same millisecond, the one written last wins. The next reconcile repairs
  both. Processes with different clocks widen this window.
- **"Not found" on a new entry.** A read just after a create can answer "not found" (17 of about 6,600 reads,
  `docs/api-behavior.md`, lag after a write). So `currentRecord` reads the entry up to five times, with 3.75 seconds of
  waits in all: Clockify waits about 8 seconds for the answer. When `NEW_TIME_ENTRY` or `NEW_TIMER_STARTED` still finds
  nothing, the delivery fails and Clockify sends it again. An entry that is missing 15 seconds after its delivery arrived
  first is gone. For every other event the entry is gone after five reads that answer 404, or after one that answers 400
  "Time entry doesn't belong to Workspace". For a delete one read decides.

The examples use two more rules that this design drops. Their `version()` text is rule 2. Their 15-minute "a webhook
row wins over a report row" window exists because they reconcile from a report. The kit reconciles from the entry
list, so `observed_at` alone orders a webhook and a list row.

## Delete and restore

- A delete keeps a tombstone: the row with `gone = 1` and the time of the delivery. A reconcile that listed the entry
  before the delete has an older `at`, so it cannot bring the entry back (rule 1). So does a delivery whose read
  started before the delete.
- A restore is a present observation that is newer than the tombstone. It replaces it (rule 3).
- A late delivery for a deleted entry reads the entry. Clockify does not find it, so the tombstone stays (rule 2).
- A late `TIME_ENTRY_DELETED` for a restored entry reads the entry too, and finds it. The row stays.
- Each complete reconcile deletes the tombstones that are older than its start.
- A tombstone of an entry that the table never held has no user and no start. A listed entry of any user replaces
  it.

## Running timers

With `running: true` a running timer is a row with `ended_at` NULL. `TIMER_STOPPED` reads the entry and stores its
end. The entry list returns a running timer, so the reconcile needs no `timeEntries.listInProgress`. With
`running: false` a running timer is out of scope: an absent observation.

## The reconcile job

It takes the users of `users.list` with status `ALL`, which names deactivated people too, in the order of their IDs and
eight at a time. The entries of deactivated people answer by list and by ID like those of the others (measured). For
each group of eight:

1. Take `at`. List each user's entries from the start of the window with `COMPLETE_LIST`. A failed page, a partial
   page, a repeated page and a list past 200,000 rows throw. The window bound is 14 hours wider than `since`, because
   Clockify reads it in the installing user's time zone.
2. Only after the whole lists arrived: decide each listed entry against its stored row, also when the row is stored for
   another user or for none, and write the changes in transactions of up to 500 statements that check the job's
   ownership (`fencedAtomic`).
3. Read each stored row of these users that no list has by its ID. Remove it when Clockify does not find the entry. Else
   store what Clockify has: the entry moved to another user, or to a page that the list had already read.
4. In the last of these transactions, store the point: the last user ID of the group and the counts so far. It is a row
   of `clockify_addon_data`, in the collection `kit/projections`.

After every user: read the rows without a user in the same way. Then, in one transaction, delete the tombstones that are
older than the start of the run, the rows that started before the window, and the point. Then run `reconciled`.

- **A run that ends early** loses only the group that it was reading. The next run goes on after the point. A restart, a
  lost job and the limits of a Worker end a run early. A point older than a day counts for nothing: the next run begins
  with the first user.
- **A read that Clockify refuses** leaves the rows that it was about as they are. The others get their turn, tombstones
  and old rows go, and the run ends as failed. Its error names the first user or entry that it could not read and how
  many more there were, and has Clockify's error as its cause. The next run begins with the first user.
- **Clockify does not answer:** eight reads in a row without an answer end the run. A job sends each read up to six
  times, so an outage costs about 50 requests, however many users there are. The next run goes on at the point. When it
  meets eight more at the same place, it passes over them, because they can be about these users only and others wait
  behind them.
- **Many missing entries.** One run reads at most 1,000 entries by ID. When more rows are in no list, the run keeps
  them, ends as failed and names their number, and the next run reads the next 1,000. The point keeps that number and the
  number of refused reads, so a run that goes on after another one ends as failed too.
- **The first run is the backfill.** It starts at the first schedule tick after `INSTALLED`.
- **Requests:** one for each 200 users, and for each user one for each 200 entries in the window, each hour. Without
  `since` this is the whole history each hour. Each row that a list does not have costs one request more.
- **D1 queries:** one for each request, for the shared request budget and the ownership of the job, and about four for
  each group of eight. `addon-sdk/tests/many-people.test.ts` counts them for 300 users: see
  [the numbers](../guides/production-kit.md#cloudflare-limits).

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

**Why a list alone removes nothing.** The twin's `partial-page` fault returns a short page with `Last-Page: false` and
loses the rows after it. Clockify also sends short middle pages that lose nothing, so no check of a page can tell
the two apart (`docs/api-behavior.md`, "Page integrity"). An entry that moves to an earlier page during the walk,
because another entry was deleted, is on no page either. The read by ID keeps the rows that the table already holds. It cannot
show an entry that the table never held: the next reconcile adds that one. This is why the harness drops queued faults
before the last reconcile.

## Out of scope for the first version

| Not in v1 | Reason |
| --- | --- |
| Sources other than time entries | The three examples keep entries. `source` leaves room for projects and tasks. |
| A scope by project or client | The projects come from add-on data that changes. A static declaration cannot name them. |
| Reconcile from the detailed report | It needs a second parser and the 15-minute rule. It would cost fewer requests. |
| Amounts for each entry | A role can hide rates. Report totals are the authority. |
| `tagIds` and custom fields | They need a second table. No example reads them. |
| A change of `fields` after release | Give the projection a new name. The next reconcile fills its table, and an add-on migration drops the old one with `DROP TABLE IF EXISTS`. An `ALTER TABLE` in an add-on migration fails on a new database, where the kit has already made the table with the new column. An earlier add-on migration that names the old table, such as an index on it, fails there too: take that migration out of the list in the same release, and do not use its version again. So give statements about this table a migration of their own. |
| Entries of a person who was removed from the workspace | Not measured: whether `users.list` still names that person. When it does not, no list has the entries. Stored rows stay as last seen, and a migrated row stays while its read by ID finds the entry. A new installation never gets these entries. |

## The examples, case by case

| Case | Example | Result |
| --- | --- | --- |
| Create, update, stop: store the entry | all three | Declaration. |
| Delete: keep a tombstone | retainer-pace, budget-alerts | Declaration. |
| Delete: remove the row | time-ledger | Declaration. `rows()` hides the tombstone. |
| Restore | all three | Declaration. |
| A delete delivery that comes again after the restore | all three | Declaration. The delivery reads the entry and keeps it. |
| Repeated delivery (`mode: reconcile`) | all three | Declaration. The read makes a repeat harmless. |
| Old delivery after a new one | all three | Declaration. |
| Webhook row against reconcile row (15-minute window) | retainer-pace, budget-alerts | Declaration: `observed_at`. The window goes. |
| Running timer as a row | retainer-pace, budget-alerts | Declaration: `running: true`. |
| Finished entries only | time-ledger | Declaration: `running: false`. |
| Running timers through `listInProgress` | retainer-pace, budget-alerts | Declaration. The entry list returns them. |
| Never delete from an incomplete list | all three | Declaration. |
| Prune old entries | retainer-pace (`KEEP_ENTRIES_MS`) | Declaration: `since`. |
| Prune before the budget period | budget-alerts | Add-on code: it filters by `started_at`. A budget that never resets needs no `since`. |
| Keep only budgeted or retained projects | budget-alerts, retainer-pace | Add-on code: a filter. The table holds more rows than today. |
| Entries by client | retainer-pace | Add-on code: it keeps `project_clients` in `changed` (from `projects.get`) and filters. |
| Hours used, pace, rounding | retainer-pace | Add-on code on `rows()`. |
| Thresholds and alerts after a change | budget-alerts | Add-on code in `changed`, with `before.projectId` and `after.projectId`. |
| Money spent, hidden or mixed amounts | retainer-pace, budget-alerts | Not handled. Add-on code in `reconciled` keeps the report totals request. |
| Count of corrected rows | retainer-pace | Declaration: `corrected` in the job result and in `reconciled`. |
| Workspace totals | time-ledger | Add-on code: a `SUM` over the table. The `ledger_totals` table goes. |
| Shortest entry to keep (a setting) | time-ledger | Add-on code: a filter in the query. The table keeps short entries. |
| `minutes` column | time-ledger | Add-on code: computed in the query. |
| Backfill that an admin starts, with progress | time-ledger | Declaration: the job reports progress for each group of eight users. |
| Backfill that resumes at the last user | time-ledger | Declaration: a run that ended early goes on after its last group of eight. |
| A user's entries with no time window | time-ledger | Declaration: no `since`. |

## Duplication this removed

Handwritten source lines (`src` without `src/generated`), measured with `git diff --numstat` when each example moved:

| Example | Lines removed | Lines added | What went |
| --- | --- | --- | --- |
| `retainer-pace` | 433 | 179 | The webhook, the ledger diff against the report, running timers, the prune, `Observed`, `version()` |
| `budget-alerts` | 427 | 180 | The same blocks |
| `time-ledger` | 293 | 15 | The webhook, the user and entry walks, both jobs, `record`, `remove`, `replaceUser` |

That is 1,153 lines removed and 374 added. The tests that read the old tables went too: the kit's rule in
`checkInvariants` proves the copy for every add-on.

Two shared blocks stay, because they are not about the copy: the currency mapping with `reportAmounts` in both
`projections.time_entries.reconciled.ts` files, and `localDay` in `periods.ts` and `budgets.ts`.

An installed add-on keeps its data. A migration of each example copies the old table into the projection and drops it.
The old tables of `retainer-pace` and `budget-alerts` had no user, and the one of `time-ledger` had no start time. The
next reconcile adds what is missing. The test of each example upgrades a database that the first release filled, and
compares the page or the totals before and after the next reconcile.

## The creator

The `projections` block of `addon.spec.json` is the whole declaration. From it the creator:

1. Refuses the `memory` store, a second projection, an own webhook on one of these events, and a migration that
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
6. Lists the projection, its handlers, its table and what starts its job in the workflow's proposal. The questions of a
   request, `--impact` and the advice about schedules count a projection as well.
