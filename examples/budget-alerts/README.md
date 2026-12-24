# Budget alerts

This add-on reads the time and money estimates of projects, raises one alert each time use crosses a threshold in
a budget period, posts it once, signed, to a configured webhook URL, and lists it in a sidebar where admins
acknowledge it. `create-clockify-addon` generated it from [`addon.spec.json`](addon.spec.json).

## What each path guarantees

**The copy of the time entries.** The `projections` block of the spec declares it, and the SDK keeps it equal to
Clockify. A webhook delivery only says that an entry changed, so the SDK reads the entry again and stores what Clockify
returns. A late, repeated or reordered delivery changes nothing, also a deletion that arrives after a restore. A read
that fails makes the webhook answer 500, and Clockify sends the event again. Every hour, and after each settings save, a
job lists every user's entries, adds missed ones, corrects changed ones and removes those that Clockify does not find.
[Projections](../../docs/maintainers/projections.md) has the rules.

The job lists the entries of every user that Clockify lists, deactivated people included, up to 200,000 for each. When
the list of one user fails or is longer, that user's entries stay as they are. The job still corrects those of the
others, but it ends as failed, and the recompute waits for the next hour. If Clockify does not list a person who was
removed from the workspace, a new installation does not count that person's entries. Entries that the add-on already has
stay.

A new estimate, a new reset and a new time zone take effect at a recompute. Until one succeeds, webhooks count the
budget with the estimate, the reset and the time zone of the last one. Webhooks count a budget only after a first
recompute has evaluated it.

**What counts.** A time budget counts a whole entry in the period that it starts in, also when the entry ends in the
next one. A running timer counts the time it has run when the add-on evaluates the budget: at each webhook for the
project and at each recompute, not each minute. An entry in the future counts after it has started. A money budget
changes only at a recompute, and it does not count expenses. Periods start in the time zone of the add-on's settings.

After each change, the add-on evaluates the time budgets of the projects that the entry is on and was on. It decides
each crossing from the stored entries, never from a payload, so a late delivery of an older version raises no alert.

**Recompute.** After the hourly job corrected the copy, it reads the budgets of the projects and the money totals of
each budget period from the detailed report, up to the present minute, and evaluates every budget. The tab shows when
the last recompute succeeded. After two hours without one, it says that the use can be old.

**Ended periods.** The use of a period can still change after its end: someone adds an entry for last week on Monday, a
timer runs over the end, or the event of a change never came. A webhook evaluates only the period that runs. The next
recompute evaluates each ended period whose entries changed, however long ago it ended, for time and for money. So an
alert about an ended period can come up to an hour later. It names its period on the page, and as `periodStart` and
`periodEnd` in the message. The add-on keeps one estimate for each budget. It compares an ended period with the estimate
of the recompute before this one, also when the estimate has changed since.

**Plan.** BASIC is the lowest plan of the add-on, because a budget period can be longer than 31 days. Measured: a FREE
workspace refuses a report over 40 days. The exact limit, 31 days, is from Clockify's documentation.

**Alerts.** Each crossing of a threshold in a budget period raises one alert, numbered in the workspace. A threshold
arms again when use falls below it, and each budget period has thresholds of its own.

**Setup.** The first time the add-on knows the use of a budget, at the first settings save or after a new estimate
or threshold, it raises no alert for the thresholds that use has already reached. The same holds when a change of the
time zone or the reset moves the start of the period, also for a threshold that raised an alert before, and for a period
that ended before the add-on saw the budget or before such a change. The tab shows the highest of them for the period
that runs, for example "already over 80 % at setup", and only a later crossing raises an alert. So saving the
settings never posts a burst of alerts for budgets that were over before the add-on saw them. When the amount of an
estimate that the add-on already knows is cut, each threshold that use now reaches is a crossing and raises an alert.

**Delivery.** A job posts each alert as JSON to the webhook URL, with an `x-budget-alerts-id` header and an
`x-budget-alerts-signature` header of `t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">`. The kit's `ctx.deliver`
sends it and keeps its state:

- A 2xx answer delivers the alert.
- After a 429, or when nobody listens at the address, the alert waits, as long as the receiver asks. The next hourly
  run after that posts the same text. The same happens after a redirect, 401, 404 or another answer about the address.
  The page shows the answer.
- After ten sends the add-on stops, and the page says so. When an admin corrects the webhook URL or saves the settings
  again, an alert that waits goes out at once.
- An answer about the alert itself, such as 422, refuses it for good.
- A 5xx answer or a lost connection may have delivered it, so it is not sent again. The page shows it as sent without
  a confirmation.

Only https addresses on public hosts receive alerts.

**Signing secret.** The settings page shows only whether a secret is saved, never the secret. An empty field keeps
the saved secret, also when the webhook URL is removed. Only the clear box removes it, and a webhook URL needs a
secret. The database holds the secret encrypted (`ctx.secrets`).

**Upgrade.** Migration 4 moves the entries that the earlier releases stored into the copy, so the budgets are right
before the first recompute. Migration 5 keeps the state of each threshold, so an update raises no alert a second time.
