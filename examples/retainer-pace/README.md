# Retainer pace

This add-on keeps the hours of each client or project retainer, shows the pace in a sidebar and a Projects tab, and
corrects its copy of the time entries every hour. `create-clockify-addon` generated it from
[`addon.spec.json`](addon.spec.json).

## What each path guarantees

**The copy of the time entries.** The `projections` block of the spec declares it, and the SDK keeps it equal to
Clockify. A webhook delivery only says that an entry changed, so the SDK reads the entry again and stores what Clockify
returns. A late, repeated or reordered delivery changes nothing, also a deletion that arrives after a restore. Every
hour, and after each settings change, a job lists every user's entries, adds missed ones, corrects changed ones and
removes those that Clockify does not find. [Projections](../../docs/maintainers/projections.md) has the rules.

The job lists the entries of the users that Clockify lists. When Clockify does not list a user who left the workspace, a
new installation does not count that user's entries. Entries that the add-on already has stay.

The copy holds the entries of the last 184 days: two of the longest periods, so that a carry has its previous period.
Running timers count until now.

**Clients.** A client retainer needs the client of each project. After each delivery for an entry, the add-on reads the
project of the entry with `projects.get` and stores the client that Clockify returns, with the time the read started. An
older read changes nothing. When Clockify refuses this read, the stored client stays. When Clockify fails, the webhook
answers 500 and Clockify sends the event again. A project that joins or leaves a client sends no event to this add-on.
The client's hours follow at the next event for an entry of the project, or at the first run of the job more than 15
minutes after the last such event: the job keeps the client that a webhook read in the last 15 minutes, because a list
can lag behind a change.

**Amounts.** The job then reads the amount of each retainer's current period from the totals of the detailed report,
which knows the rates.

**Upgrade.** Migration 3 moves the entries that the first release stored into the copy, so the totals are right before
the first reconciliation.
