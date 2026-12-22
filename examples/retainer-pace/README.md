# Retainer pace

This add-on keeps the hours of each client or project retainer, shows the pace in a sidebar and a Projects tab, and
corrects the totals from the detailed report every hour. `create-clockify-addon` generated it from
[`addon.spec.json`](addon.spec.json).

## What each path guarantees

**Time entry webhooks.** A delivery is a notification that an entry changed. It can arrive late, twice or out of
order, so the add-on does not store its payload:

- For every event, it reads the entry again with `timeEntries.get` and stores what Clockify returns, with the
  time the read started. A read that started before the stored one changes nothing. So a late delivery of an older
  version, a late creation after a deletion and a late start after a stop change nothing.
- A client retainer needs the client of each project. For every event except a deletion, the add-on also reads the
  project of the entry with `projects.get` and stores the client that Clockify returns, with the time the read started.
  An older read changes nothing, so an overlapping or late event does not move hours to a wrong client. When Clockify
  refuses this read, the stored client stays until the next event for an entry of the project or a reconciliation more than
  15 minutes later.
- A project that joins or leaves a client sends no event to this add-on. The client's hours follow at the next event
  for an entry of the project, or at the first reconciliation more than 15 minutes after the last such event.
- When Clockify says that it does not have the entry, the add-on marks the entry deleted. An old deletion that arrives
  after the entry was restored finds the entry and changes nothing.
- When Clockify does not show a new entry within a few seconds, the webhook answers 500 and Clockify sends the event
  again. If the entry is still missing then, somebody deleted it.
- When the read fails for any other reason, the webhook answers 500 too and Clockify sends the event again.
- A repeated delivery reads the entry again and counts it once (`"mode": "reconcile"`). `"mode": "once"` would be wrong
  here: an entry that returns to an earlier version can send an identical payload, and the add-on would ignore the
  change.

**Reconciliation.** Every hour, and after each settings change, a job reads the detailed report of the current
period, and of the previous period when unused hours carry over. It adds missed entries, corrects changed ones and
removes those that the report no longer lists. It keeps what a webhook changed in the last 15 minutes, the client of a
project included, because the report can lag behind a change. Running timers come from `timeEntries.listInProgress` and count until now.

**Plan.** BASIC is the lowest plan of the add-on. A retainer period can last 92 days, and Clockify's documentation gives
a report over more than 31 days from BASIC on. This was not measured on a FREE workspace.

## What the numbers mean

- An entry counts whole in the period in which it starts, in the retainer's time zone, also when it ends in the next one.
- "Expected by now" and "Projected" count only the working days of the workspace settings, not holidays or time off.
- `carry` adds what the previous period left of its own hours. Hours that were carried into that period do not carry again.
