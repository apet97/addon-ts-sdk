# Budget alerts

This add-on reads the time and money estimates of projects, raises one alert each time use crosses a threshold in
a budget period, posts it once, signed, to a configured webhook URL, and lists it in a sidebar where admins
acknowledge it. `create-clockify-addon` generated it from [`addon.spec.json`](addon.spec.json).

## What each path guarantees

**Time entry webhooks.** A delivery is a notification that an entry changed. It can arrive late, twice or out of
order, so the add-on does not store its payload:

- For `TIME_ENTRY_DELETED`, it marks the entry deleted at once, without a read.
- For every other event, it reads the entry again with `timeEntries.get` and stores what Clockify returns, with the
  time the read started. A stored entry changes only for a read that started later.
- When Clockify refuses the read, for example with 400, 403 or 404, the entry stays as it is, and the next delivery
  for it or the next recompute settles it. A deleted entry has nothing to read, so it stays deleted until Clockify
  returns it again after a restore.
- When the read is rate limited or Clockify fails, with 429 or 5xx, the webhook answers 500 and Clockify sends the
  event again.
- A second delivery of an identical payload runs nothing (`"mode": "once"`).

After it stores the entry, the add-on evaluates the time budgets of the projects that the entry is on and was on.
It decides each crossing from the stored entries, never from a payload, so a late delivery of an older version
raises no alert.

**What counts.** A time budget counts a whole entry in the period that it starts in, also when the entry ends in the
next one. A running timer counts the time it has run when the add-on evaluates the budget: at each webhook for the
project and at each recompute, not each minute. An entry in the future counts after it has started. A money budget
changes only at a recompute, and it does not count expenses. Periods start in the time zone of the add-on's settings.

**Recompute.** Every hour, and after each settings save, a job reads the detailed report of each budget period,
brings the entries and the money totals to it, and evaluates every budget. It keeps what a webhook changed in the
last 15 minutes, because the report can lag behind a change.

**Alerts.** Each crossing of a threshold in a budget period raises one alert, numbered in the workspace. A threshold
arms again when use falls below it, and a new budget period arms every threshold.

**Setup.** The first time the add-on knows the use of a budget, at the first settings save or after a new estimate
or threshold, it raises no alert for the thresholds that use has already reached. The same holds when the time zone
or the reset of a budget changes. The tab shows the highest of them, for example "already over 80 % at setup", and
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
