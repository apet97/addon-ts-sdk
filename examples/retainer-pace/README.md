# Retainer pace

This add-on keeps the hours of each client or project retainer, shows the pace in a sidebar and a Projects tab, and
corrects the totals from the detailed report every hour. `create-clockify-addon` generated it from
[`addon.spec.json`](addon.spec.json).

## What each path guarantees

**Time entry webhooks.** A delivery is a notification that an entry changed. It can arrive late, twice or out of
order, so the add-on does not store its payload:

- For `TIME_ENTRY_DELETED`, it marks the entry deleted at once, without a read.
- For every other event, it reads the entry again with `timeEntries.get` and stores what Clockify returns, with the
  time the read started. A stored entry changes only for a read that started later. So a late delivery of an older
  version, a late creation after a deletion and a late start after a stop change nothing.
- When Clockify refuses the read, for example with 400, 403 or 404, the entry stays as it is, and the next delivery
  for it or the next reconciliation settles it. A deleted entry has nothing to read, so it stays deleted until
  Clockify returns it again after a restore.
- When the read is rate limited or Clockify fails, with 429 or 5xx, the webhook answers 500 and Clockify sends the
  event again.
- A second delivery of an identical payload runs nothing (`"mode": "once"`).

**Reconciliation.** Every hour, and after each settings change, a job reads the detailed report of the current
period. It adds missed entries, corrects changed ones and removes those that the report no longer lists. It keeps
what a webhook changed in the last 15 minutes, because the report can lag behind a change. Running timers come from
`timeEntries.listInProgress` and count until now.
