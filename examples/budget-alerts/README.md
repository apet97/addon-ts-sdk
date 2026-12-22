# Budget alerts

This add-on reads the time and money estimates of projects, raises one alert each time use crosses a threshold in
a budget period, posts it once, signed, to a configured webhook URL, and lists it in a sidebar where admins
acknowledge it. `create-clockify-addon` generated it from [`addon.spec.json`](addon.spec.json).

## What each path guarantees

**The copy of the time entries.** The `projections` block of the spec declares it, and the SDK keeps it equal to
Clockify. A webhook delivery only says that an entry changed, so the SDK reads the entry again and stores what Clockify
returns. A late, repeated or reordered delivery changes nothing. Every hour, and after each settings save, a job lists
every user's entries, adds missed ones, corrects changed ones and removes deleted ones.
[Projections](../../docs/maintainers/projections.md) has the rules.

After each change, the add-on evaluates the time budgets of the projects that the entry is on and was on. It decides
each crossing from the stored entries, never from a payload, so a late delivery of an older version raises no alert.

**Recompute.** After the hourly job corrected the copy, it reads the budgets of the projects and the money totals of
each budget period from the detailed report, and evaluates every budget.

**Alerts.** Each crossing of a threshold in a budget period raises one alert, numbered in the workspace. A threshold
arms again when use falls below it, and a new budget period arms every threshold.

**Setup.** The first time the add-on knows the use of a budget, at the first settings save or after a new estimate
or threshold, it raises no alert for the thresholds that use has already reached. The tab shows the highest of them,
for example "already over 80 % at setup", and only a later crossing raises an alert. So saving the settings never
posts a burst of alerts for budgets that were over before the add-on saw them.

**Delivery.** A job posts each alert as JSON to the webhook URL, with an `x-budget-alerts-id` header and an
`x-budget-alerts-signature` header of `t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">`. A 2xx answer
delivers the alert. A refused connection or a 3xx or 4xx answer refuses it. A 5xx answer or a lost connection may
have delivered it, so it is not sent again. Only https addresses on public hosts receive alerts.

**Signing secret.** The settings page shows only whether a secret is saved, never the secret. An empty field keeps
the saved secret, also when the webhook URL is removed. Only the clear box removes it, and a webhook URL needs a
secret.

**Upgrade.** Migration 2 moves the entries that the first release stored into the copy, so the budgets are right before
the first recompute.
