# Time ledger

This add-on keeps a ledger of every finished time entry in a workspace, with the workspace total, and shows the total
in a sidebar. `create-clockify-addon` generated it from [`addon.spec.json`](addon.spec.json). It is the platform's
full-feature example: its spec uses every kind of declaration the generator supports.

| Spec feature           | Here                                                                                                                       |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Component              | `components.ledger`, an admin sidebar with a `backfill` action that starts a job                                           |
| Settings               | Managed settings with one number, `minimumMinutes`                                                                         |
| Storage and migrations | Three tables in migration 1; migration 2 adds `minutes` and fills it from `seconds`                                        |
| Scheduled job          | `jobs.reconcile`, every hour                                                                                               |
| Long-running job       | `jobs.backfill`, one user at a time, resuming after the last user it finished                                              |
| Webhooks               | `NEW_TIME_ENTRY`, `TIME_ENTRY_UPDATED` and `TIME_ENTRY_DELETED`, each delivery handled once                                |
| Lifecycle              | `installed` (reads the workspace name), `statusChanged`, `settingsUpdated` and `deleted` (removes every row)               |
| Upgrade                | Migration 2 runs on a database that release 1 filled; [`tests/invariants.ts`](tests/invariants.ts) proves the rows survive |

## What each path guarantees

**Webhooks.** A delivery records the entry from its payload, or removes it when it was deleted, is still running or is
shorter than the minimum. The total moves by the difference to what the ledger held, in the same transaction, so a
repeated delivery counts once.

**Reconcile and backfill.** Both walk every user's entries page by page. A walk that meets a repeated, skipped or
partial page stops and the job fails, so a partial list never removes rows; the next hour tries again. A complete
walk makes the user's rows equal to Clockify's finished entries.

**Removal.** `DELETED` removes the workspace's rows from all three tables.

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

[`tests/planted.json`](tests/planted.json) lists ten bugs. `npm run planted` plants each in a copy of the app and warns when no
test notices it.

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

| Input                                | Values varied                                | Where                                      | Planted                                          |
| ------------------------------------ | -------------------------------------------- | ------------------------------------------ | ------------------------------------------------ |
| Entry `timeInterval.start`, `end`    | 1 s to 4 h in whole seconds; changed lengths | minutes and match-with-Clockify invariants | minutes rounded to nearest                       |
| Running entry (`end` null)           | a seeded running timer                       | match-with-Clockify invariant              | running entry recorded as 0 s                    |
| Entry `userId`, users list           | every member of the twin                     | match-with-Clockify invariant              | wrong person                                     |
| Entry `id`, webhook event            | created, changed, deleted; delivered or lost | total and match-with-Clockify invariants   | reconcile never removes; removal keeps the total |
| Setting `minimumMinutes`             | 0, 5, 30                                     | match-with-Clockify and page invariants    | minimum ignored                                  |
| Workspace `name`, lifecycle `status` | stored only; no output reads them            | —                                          | —                                                |

## Commands

```sh
npm run verify            # typecheck, spec and scope check, lint, format and tests
npm run ready             # Marketplace readiness audit in the emulator
```
