# Budget alerts

This add-on reads the time and money estimates of projects, raises one alert each time use crosses a threshold in
a budget period, posts it once, signed, to a configured webhook URL, and lists it in a sidebar where admins
acknowledge it. `create-clockify-addon` generated it from [`addon.spec.json`](addon.spec.json).

## What each path guarantees

**Time entry webhooks.** A delivery is a notification that an entry changed. It can arrive late, twice or out of
order, so the add-on does not store its payload:

- For every event, it reads the entry again with `timeEntries.get` and stores what Clockify returns, with the time the
  read started. A stored entry changes only for a read that started later.
- When Clockify says that it does not have the entry, the add-on marks the entry deleted. An old deletion that arrives
  after the entry was restored finds the entry and changes nothing.
- When Clockify does not show a new entry within a few seconds, the webhook answers 500 and Clockify sends the event
  again. If the entry is still missing then, somebody deleted it.
- When the read fails for any other reason, the webhook answers 500 too and Clockify sends the event again.
- A second delivery of an identical payload reads the entry again and counts it once (`"mode": "reconcile"`). `once`
  would drop an edit back to an earlier value, because its payload equals the payload of the earlier edit.
- When a person splits an entry, Clockify reports the first part as updated and the second as new, so both count at once.

After it stores the entry, the add-on evaluates the time budgets of the projects that the entry is on and was on.
It decides each crossing from the stored entries, never from a payload, so a late delivery of an older version
raises no alert.

A new estimate, a new reset and a new time zone take effect at a recompute, which first reads the entries of the
period. Until a recompute succeeds, webhooks count the budget with the estimate, the reset and the time zone of the
last one. Webhooks count a budget only after a first recompute has evaluated it, also after an upgrade from a version
that did not store the time zone of the last recompute.

**What counts.** A time budget counts a whole entry in the period that it starts in, also when the entry ends in the
next one. A running timer counts the time it has run when the add-on evaluates the budget: at each webhook for the
project and at each recompute, not each minute. An entry in the future counts after it has started. A money budget
changes only at a recompute, and it does not count expenses. Periods start in the time zone of the add-on's settings.

**Recompute.** Every hour, and after each settings save, a job reads the detailed report of each budget period,
brings the entries and the money totals to it, and evaluates every budget. It keeps what a webhook changed in the
last 15 minutes, because the report can lag behind a change. So a lost event and a wrong read right after a change
can stay for more than an hour.

**Plan.** BASIC is the lowest plan of the add-on. A budget period can be longer than 31 days, and Clockify's
documentation gives a report over more than 31 days from BASIC on. This was not measured on a FREE workspace.

**Alerts.** Each crossing of a threshold in a budget period raises one alert, numbered in the workspace. A threshold
arms again when use falls below it, and a new budget period arms every threshold.

**Setup.** The first time the add-on knows the use of a budget, at the first settings save or after a new estimate
or threshold, it raises no alert for the thresholds that use has already reached. The same holds when a change
of the time zone or the reset moves the start of the period, also for a threshold that raised an alert before. The tab shows the highest of them, for example "already over 80 % at setup", and
only a later crossing raises an alert. So saving the settings never posts a burst of alerts for budgets that were
over before the add-on saw them. When the amount of an estimate that the add-on already knows is cut, each threshold
that use now reaches is a crossing and raises an alert.

**Delivery.** A job posts each alert as JSON to the webhook URL, with an `x-budget-alerts-id` header and an
`x-budget-alerts-signature` header of `t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">`. The kit's `ctx.deliver`
sends it and keeps its state:

- A 2xx answer delivers the alert.
- After a 429, or when nobody listens at the address, the alert waits, as long as the receiver asks. The next hourly
  run after that posts the same text.
- A redirect, 401, 404 or another answer about the address blocks the alert, and the page says so. It goes out after
  an admin corrects the webhook URL or saves the settings again.
- An answer about the alert itself, such as 422, refuses it for good.
- A 5xx answer or a lost connection may have delivered it, so it is not sent again. The page shows it as sent without
  a confirmation.

Only https addresses on public hosts receive alerts.

**Signing secret.** The settings page shows only whether a secret is saved, never the secret. An empty field keeps
the saved secret, also when the webhook URL is removed. Only the clear box removes it, and a webhook URL needs a
secret. The database holds the secret encrypted (`ctx.secrets`).
