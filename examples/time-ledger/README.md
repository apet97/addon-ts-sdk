# Time ledger

This add-on keeps a copy of every finished time entry in a workspace and shows the count and the hours in a sidebar.
`create-clockify-addon` generated it from [`addon.spec.json`](addon.spec.json). It is the smallest example of a
projection: it has no webhook, job or sync code of its own.

| Spec feature           | Here                                                                                                       |
| ---------------------- | ---------------------------------------------------------------------------------------------------------- |
| Projection             | `entries`: finished time entries. The SDK owns the table, the webhooks, the hourly job and the deletes     |
| Component              | `components.ledger`, an admin sidebar with a `backfill` action that starts the projection's job            |
| Settings               | Managed settings with one number, `minimumMinutes`                                                         |
| Storage and migrations | Migrations 1 and 2 hold the ledger of the first releases. Migration 3 moves it into the projection         |
| Lifecycle              | `installed` (reads the workspace name), `statusChanged`, `settingsUpdated` and `deleted` (removes the row) |

[`csv-time-import`](../csv-time-import/addon.spec.json) shows a job that resumes.

## What each path guarantees

**The copy.** The SDK keeps the projection equal to Clockify after late, repeated, reordered and lost deliveries. An
entry leaves the copy only when Clockify does not find it. The hourly job lists the entries of the users that Clockify
lists. When Clockify does not list a user who left the workspace, a new installation does not count that user's entries.
[Projections](../../docs/maintainers/projections.md) has the rules.

**The page.** It counts the entries of the copy that are not shorter than the minimum, in one query. So a new minimum
applies at once, and no stored total can go stale.

**Upgrade.** Migration 3 copies the old ledger, which had no start times, so the count and hours are right before the
first reconcile. The first reconcile adds the start times.

**Removal.** `DELETED` removes the workspace's rows.

## Invariants

`checkInvariants` adds the rule that the projection equals Clockify's entries.
[`tests/invariants.ts`](tests/invariants.ts) declares the rules of this add-on, and
[`tests/projections.test.ts`](tests/projections.test.ts) checks them in seeded runs against the Clockify twin, with
rate limits, repeated pages, lost and repeated deliveries, an upgrade from migration 2 with stored data, and removal.

- The page shows Clockify's finished entries and hours.
- An upgrade keeps every stored entry: the page is right before the first reconcile.
- Removal deletes the installation and the add-on's rows (built in).

[`tests/planted.test.ts`](tests/planted.test.ts) plants six bugs in a copy of `src` and shows that each breaks a named
invariant.

| Output or input          | Values in the runs                                  | Planted bug                                 |
| ------------------------ | --------------------------------------------------- | ------------------------------------------- |
| Page: entry count        | the twin's finished entries at or above the minimum | one entry too many; deleted entries counted |
| Page: hours              | the twin's seconds, summed in the test              | hours rounded down                          |
| Setting `minimumMinutes` | 0, 5, 30                                            | minimum ignored                             |
| Ledger of release 2      | the twin's finished entries                         | upgrade without the copy                    |
| Uninstall                | no row left                                         | removal only marks inactive                 |

## Commands

```sh
npm run verify            # typecheck, spec and scope check, lint, format and tests
npm run ready             # Marketplace readiness audit in the emulator
```
