# Retainer pace

This add-on keeps the hours of each client or project retainer, shows the pace in a sidebar and a Projects tab, and
corrects its copy of the time entries every hour. `create-clockify-addon` generated it from
[`addon.spec.json`](addon.spec.json).

## What each path guarantees

**The copy of the time entries.** The `projections` block of the spec declares it, and the SDK keeps it equal to
Clockify. A webhook delivery only says that an entry changed, so the SDK reads the entry again and stores what Clockify
returns. A late, repeated or reordered delivery changes nothing. Every hour, and after each settings change, a job
lists every user's entries, adds missed ones, corrects changed ones and removes deleted ones.
[Projections](../../docs/maintainers/projections.md) has the rules.

The copy holds the entries of the last 184 days: two of the longest periods, so that a carry has its previous period.
Running timers count until now.

**Clients and amounts.** After the job corrected the copy, it reads the clients of the projects, then the amount of
each retainer's current period from the totals of the detailed report, which knows the rates.

**Upgrade.** Migration 2 moves the entries that the first release stored into the copy, so the totals are right before
the first reconciliation.
