# Time ledger

This add-on keeps a copy of every finished time entry in a workspace and shows the count and the hours in a sidebar.
`create-clockify-addon` generated it from [`addon.spec.json`](addon.spec.json). It is the smallest example of a
projection: it has no webhook, job or sync code of its own.

| Spec feature           | Here                                                                                                   |
| ---------------------- | ------------------------------------------------------------------------------------------------------ |
| Projection             | `entries`: finished time entries. The SDK owns the table, the webhooks, the hourly job and the deletes |
| Component              | `components.ledger`, an admin sidebar with a `backfill` action that starts the projection's job        |
| Settings               | Managed settings with one number, `minimumMinutes`, that can be a fraction                             |
| Storage and migrations | Migrations 1 to 3 hold the ledger of the first releases. Migration 4 moves it into the projection      |
| Lifecycle              | `installed` (creates the workspace's row), `statusChanged` and `deleted` (removes the row)             |

[`csv-time-import`](../csv-time-import/addon.spec.json) shows a job that resumes.

## What each path guarantees

**The copy.** The SDK keeps the projection equal to Clockify after late, repeated, reordered and lost deliveries. An
entry leaves the copy only when Clockify does not find it. A refused or failed read changes nothing: the delivery fails,
and Clockify sends it again. The hourly job lists the entries of every user that Clockify lists, deactivated people
included, up to 200,000 for each. When the list of one user fails, repeats or skips a page, or is longer, that user's
entries stay as they are. The job still corrects those of the others, ends as failed, and the next hour tries again. If
Clockify does not list a person who was removed from the workspace, a new installation does not count that person's
entries. [Projections](../../docs/maintainers/projections.md) has the rules.

**The page.** It counts the entries of the copy that are not shorter than the minimum, in one query. So a new minimum
applies at once, and no stored total can go stale. The sentence names a minimum above 0. Until the hourly job has read
every person, and after a run that failed, the page says that the total can be incomplete. The minimum can be a fraction: with 8.3 minutes, an entry of 8
minutes and 18 seconds counts.

**Upgrade.** Migration 4 copies the old ledger, which had no start times, so the count and hours are right before the
first reconcile. The first reconcile adds the start times.

**Removal.** `DELETED` removes the workspace's rows. A webhook or a job that is still running at that moment writes no
new row.

## Invariants

`checkInvariants` adds the rule that the projection equals Clockify's entries.
[`tests/invariants.ts`](tests/invariants.ts) declares the rules of this add-on, and
[`tests/projections.test.ts`](tests/projections.test.ts) checks them in seeded runs against the Clockify twin, with
rate limits, repeated pages, lost and repeated deliveries, an upgrade from migration 1 with stored data, and removal.

- The page shows Clockify's finished entries and hours.
- An upgrade keeps every stored entry: the page is right before the first reconcile.
- Removal deletes the installation and the add-on's rows (built in).

[`tests/removal.test.ts`](tests/removal.test.ts) lets an uninstall overtake a webhook and a reconcile.
[`tests/overlap.test.ts`](tests/overlap.test.ts) changes an entry while the add-on still handles its last webhook, and
refuses the add-on's reads.

[`tests/planted.json`](tests/planted.json) lists bugs. `npm run planted` plants each in a copy of the app and fails
when no test notices it.

| Output or input          | Values in the runs                                                  | Planted bug                                 |
| ------------------------ | ------------------------------------------------------------------- | ------------------------------------------- |
| Page: entry count        | the twin's finished entries at or above the minimum                 | one entry too many; deleted entries counted |
| Page: hours              | the twin's seconds, summed in the test                              | hours rounded down                          |
| Setting `minimumMinutes` | 0, 5, 8.3, 15.5, 30; entries of exactly that length and 1 s shorter | minimum ignored                             |
| Ledger of release 1      | the twin's finished entries                                         | upgrade without the copy                    |
| Uninstall                | no row left                                                         | removal only marks inactive                 |

## Commands

```sh
npm run verify            # typecheck, spec and scope check, lint, format and tests
npm run ready             # Marketplace readiness audit in the emulator
```
