# Time ledger

This add-on keeps a ledger of every finished time entry in a workspace, with the workspace total, and shows the total
in a sidebar. `create-clockify-addon` generated it from [`addon.spec.json`](addon.spec.json). It is the platform's
full-feature example: its spec uses every kind of declaration the generator supports.

| Spec feature           | Here                                                                                                                                                           |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Component              | `components.ledger`, an admin sidebar with a `backfill` action that starts a job                                                                               |
| Settings               | Managed settings with one number, `minimumMinutes`                                                                                                             |
| Storage and migrations | Three tables in migration 1; migration 2 adds `minutes` and fills it from `seconds`; migration 3 adds the table of the backfill                                |
| Scheduled job          | `jobs.reconcile`, every hour                                                                                                                                   |
| Long-running job       | `jobs.backfill`, one user at a time; a resumed run skips the users that the stopped run finished                                                               |
| Webhooks               | `NEW_TIME_ENTRY`, `TIMER_STOPPED`, `TIME_ENTRY_UPDATED`, `TIME_ENTRY_SPLIT`, `TIME_ENTRY_DELETED` and `TIME_ENTRY_RESTORED`; each reads the entry as it is now |
| Lifecycle              | `installed` (reads the workspace name), `statusChanged`, `settingsUpdated` and `deleted` (removes every row)                                                   |
| Upgrade                | Migration 2 runs on a database that release 1 filled; [`tests/invariants.ts`](tests/invariants.ts) proves the rows survive                                     |

## What each path guarantees

**Webhooks.** A delivery names the entry, and the handler records it as Clockify has it now, or removes it when it was
deleted, is still running or is shorter than the minimum. It reads the entry again after each write, so a late, reordered
or overlapping delivery does not bring an older version back. The total moves by the difference to what the ledger held,
in the same transaction, so a repeated delivery counts once. Four cases wait for the next reconcile:

- Clockify can answer "not found" for an entry that was just created. The add-on asks again for 1.5 seconds, and does not
  take the answer for a deletion.
- An entry that Clockify shows and then does not find for 1.5 seconds counts as deleted.
- No recording shows whether Clockify reports the new part of a split entry. The part that the event names is corrected
  at once.
- A reconcile or a backfill can write the list that it read just before a webhook changed the same entry.

**Reconcile and backfill.** Both walk every user's entries page by page. A walk that meets a repeated or skipped
page, or an answer marked as partial, stops and the job fails without a change to that user's rows; the next hour tries
again. A complete walk makes the user's rows equal to Clockify's finished entries. Clockify also sends short pages in the
middle of a complete list, so a short page alone is no error. If one ever lost entries, their rows would be missing until
the next reconcile. A backfill that stopped continues with the users that it did not finish, also when the members
changed in between.

**Settings.** A new minimum applies to new deliveries at once and to the stored entries with the next reconcile. It can
be a fraction, such as 2.5.

**Removal.** `DELETED` removes the workspace's rows from all four tables. A webhook or a backfill that is still running at
that moment writes no new row.

## Invariants

[`tests/invariants.ts`](tests/invariants.ts) declares the business rules with `defineInvariants` from
`@apet97/clockify-addon-sdk/testing`, and [`tests/invariants.test.ts`](tests/invariants.test.ts) checks them with
`checkInvariants`: seeded runs against the Clockify twin, with rate limits, repeated pages, lost and repeated
deliveries injected, an upgrade from migration 1 with stored data, and removal.

- The total equals the sum of the ledger.
- A source entry is counted once.
- Minutes round each entry up.
- After a reconcile, the ledger matches Clockify: each entry's person and seconds.
- The page shows Clockify's finished entries and hours.
- An upgrade keeps every stored entry.
- Removal deletes the installation and the add-on's rows (built in).

[`tests/removal.test.ts`](tests/removal.test.ts) stops a backfill, and lets an uninstall overtake a backfill and a
webhook. [`tests/overlap.test.ts`](tests/overlap.test.ts) runs overlapping deliveries and reads that Clockify refuses.

[`tests/planted.test.ts`](tests/planted.test.ts) plants nine bugs in a copy of `src` and shows that each breaks a
named invariant.

## Output coverage

| Output       | Field                 | Compared with                                                     | Where                         | Planted                                                |
| ------------ | --------------------- | ----------------------------------------------------------------- | ----------------------------- | ------------------------------------------------------ |
| Sidebar page | entry count           | the twin's finished entries at or above the minimum               | page invariant (settled)      | one entry too many                                     |
|              | hours                 | the twin's entries' seconds, summed in the test                   | page invariant (settled)      | hours rounded down                                     |
| Ledger rows  | `entry_id`, `seconds` | the twin's finished entries; a running timer is seeded            | match-with-Clockify invariant | reconcile never removes; running entry recorded as 0 s |
|              | `user_id`             | the twin entry's user                                             | match-with-Clockify invariant | wrong person                                           |
|              | `minutes`             | `ceil(seconds / 60)`; steps save whole seconds, not whole minutes | minutes invariant             | minutes rounded to nearest                             |
| Totals row   | `seconds`, `entries`  | the sum and count of the rows                                     | total invariant               | removal keeps the total                                |
| Uninstall    | every row             | none left                                                         | built-in cleanup invariant    | removal only marks inactive                            |

## Input coverage

Every input the app's `src` reads, the values the runs give it, and the planted change that ignores it and must
fail.

| Input                                | Values varied                                                                                   | Where                                      | Planted                                          |
| ------------------------------------ | ----------------------------------------------------------------------------------------------- | ------------------------------------------ | ------------------------------------------------ |
| Entry `timeInterval.start`, `end`    | 1 s to 4 h in whole seconds; changed lengths                                                    | minutes and match-with-Clockify invariants | minutes rounded to nearest                       |
| Running entry (`end` null)           | a seeded running timer                                                                          | match-with-Clockify invariant              | running entry recorded as 0 s                    |
| Entry `userId`, users list           | every member of the twin                                                                        | match-with-Clockify invariant              | wrong person                                     |
| Entry `id`, webhook event            | created, changed, deleted; delivered or lost; stopped, split, restored in `independent.test.ts` | total and match-with-Clockify invariants   | reconcile never removes; removal keeps the total |
| Setting `minimumMinutes`             | 0, 5, 15.5, 30                                                                                  | match-with-Clockify and page invariants    | minimum ignored                                  |
| Workspace `name`, lifecycle `status` | stored only; no output reads them                                                               | —                                          | —                                                |

## Commands

```sh
npm run verify            # typecheck, spec and scope check, lint, format and tests
npm run ready             # Marketplace readiness audit in the emulator
```
