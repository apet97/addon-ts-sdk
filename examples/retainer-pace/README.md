# Retainer pace

This add-on keeps the hours of each client or project retainer, shows the pace in a sidebar and a Projects tab, and
corrects its copy of the time entries every hour. `create-clockify-addon` generated it from
[`addon.spec.json`](addon.spec.json).

## What each path guarantees

**The copy of the time entries.** The `projections` block of the spec declares it, and the SDK keeps it equal to
Clockify. A webhook delivery only says that an entry changed, so the SDK reads the entry again and stores what Clockify
returns. A late, repeated or reordered delivery changes nothing, also a deletion that arrives after a restore. A read
that fails makes the webhook answer 500, and Clockify sends the event again. Every hour, and after each settings change,
a job lists every user's entries, adds missed ones, corrects changed ones and removes those that Clockify does not find.
[Projections](../../docs/maintainers/projections.md) has the rules.

The job lists the entries of every user that Clockify lists, deactivated people included, up to 200,000 for each. When
the list of one user fails or is longer, that user's entries stay as they are. The job still corrects those of the
others, but it ends as failed, and the clients and amounts below wait for the next hour. If Clockify does not list a
person who was removed from the workspace, a new installation does not count that person's entries. Entries that the
add-on already has stay.

The copy holds the entries of the last 184 days: two of the longest periods, so that a carry has its previous period.
Running timers count until now.

**Names.** An admin enters the name of a project or client. An archived one counts when no active one has the name. When
two have the same name, the form asks for the ID, and the pages show the ID beside the names of both retainers. A
retainer keeps the name of its last save, also after a change of the name in Clockify.

**Clients.** A client retainer needs the client of each project. After each delivery for an entry, the add-on reads the
project of the entry with `projects.get` and stores the client that Clockify returns, with the time the read started. An
older read changes nothing. When Clockify refuses this read, the stored client stays. When Clockify fails, the webhook
answers 500 and Clockify sends the event again. A project that joins or leaves a client sends no event to this add-on.
The client's hours follow at the next event for an entry of the project, or at the first run of the job more than 15
minutes after the last such event: the job keeps the client that a webhook read in the last 15 minutes, because a list
can lag behind a change.

**Amounts.** The job then reads the amount of each retainer's current period from the totals of the detailed report,
which knows the rates, and stores it with the days of that period. In a new period the page shows only the budget until
the next run, not the amount of the period before.

**Upgrade.** Migration 3 moves the entries that the earlier releases stored into the copy, so the totals are right
before the first reconciliation. After migration 4, the page shows no used amount until the next reconciliation.

**Plan.** BASIC is the lowest plan of the add-on, because a retainer period can last 92 days. Measured: a FREE workspace
refuses a report over 40 days. The exact limit, 31 days, is from Clockify's documentation.

## What the numbers mean

- An entry counts whole in the period in which it starts, in the retainer's time zone, also when it ends in the next one.
- Every entry on a project of the retainer uses its hours, billable or not. The amount takes billable work only.
- When the workspace rounds time in reports, the hours are rounded in the same way, and the amounts are not. The page says
  so. Do not compare the two there, and do not bill rounded time from the amount.
- "Expected by now" and "Projected" count only the working days of the workspace settings, not holidays or time off.
- `carry` adds what the previous period left of its own hours. Hours that were carried into that period do not carry again.
