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
- It reads the client of the entry's project with `projects.get`, not from the payload, so an old delivery does not
  move the project to an earlier client.
- When Clockify answers after `TIME_ENTRY_DELETED` that it does not have the entry, it marks the entry deleted. An old
  deletion that arrives after the entry was restored finds the entry and changes nothing. After another refusal, such
  as 401 or 403, the webhook answers 500 and Clockify sends the event again.
- When Clockify refuses the read after another event, for example with 400, 403 or 404, the entry stays as it is, and
  the next delivery for it or the next reconciliation settles it.
- When the read is rate limited or Clockify fails, with 429 or 5xx, the webhook answers 500 and Clockify sends the
  event again.
- A repeated delivery reads the entry again and counts it once (`"mode": "reconcile"`). `"mode": "once"` would be wrong
  here: an entry that returns to an earlier version sends an identical payload, and the add-on would ignore the change.

**Reconciliation.** Every hour, and after each settings change, a job reads the detailed report of the current
period, and of the previous period when unused hours carry over. It adds missed entries, corrects changed ones and
removes those that the report no longer lists. It keeps what a webhook changed in the last 15 minutes, because the
report can lag behind a change. Running timers come from `timeEntries.listInProgress` and count until now.

## What the numbers mean

- An entry counts whole in the period in which it starts, in the retainer's time zone, also when it ends in the next one.
- "Expected by now" and "Projected" count only the working days of the workspace settings, not holidays or time off.
- `carry` adds what the previous period left of its own hours. Hours that were carried into that period do not carry again.
