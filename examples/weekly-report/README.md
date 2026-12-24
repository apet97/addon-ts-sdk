# Weekly report

This add-on builds a report of each full week: the time, the billable time and the billable amount of each project and
each user. It keeps the reports on an admin page and can send each one, signed, to a webhook URL.
`create-clockify-addon` generated it from [`addon.spec.json`](addon.spec.json).

## What it does

- **Settings.** An admin chooses the day, the hour, the time zone, the webhook URL and up to 50 projects by name or ID.
  The first report comes after the first save, which also makes the signing secret.
- **Report.** A job runs every hour. When a week is due, it reads the detailed report of that week and stores the
  result once. A later change in Clockify does not change a stored report.
- **Page.** It shows the newest 52 weeks, and the projects and users of the newest report.
- **Stored.** It keeps the newest 104 reports, with the time and the amount of each user, and deletes older ones. An
  uninstall deletes all of them.
- **Delivery.** It posts each report as JSON, with an `x-weekly-report-id` header and an `x-weekly-report-signature`
  header of `t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">`. The ID is the same in each send of one report.

Only an owner or admin can open the reports and the settings.

## How it decides

**Which week.** A week starts on the first day of the week in the workspace settings, at midnight in the chosen time
zone. Its report is due from the first chosen day and hour after the week ends, on the wall clock of that time zone.
After a stop of more than one week, the add-on builds only the newest week. When an owner changes the first day of the
week, the next report starts on the new day and can share up to six days with the report before it. The dates in each
report show it.

**What counts.** An entry counts whole in the week in which it starts, also when it ends in the next one. A running timer
does not count. With projects in the settings, only their time counts. Deactivated users and archived projects count.

**Money.** The billable amount of the week is Clockify's own total. The amount of a project or user is the sum of the
exact amounts of its entries, rounded once. Each currency has its own amount, and two currencies are never added. When
Clockify hides amounts from the add-on, the report says so and shows no number.

**When a read fails.** The add-on stores no numbers from a read that failed, was not complete or changed on the way. It
tries again in the next hour, at most 24 times, and the page shows the problem. When it cannot even read the workspace,
it tries again each hour without an end, so the report still comes after a long outage. When Clockify refuses the
report, for example because of the plan, the page says so and the add-on does not try that week again.

| Answer of the receiver                                           | What happens                                     |
| ---------------------------------------------------------------- | ------------------------------------------------ |
| 2xx                                                              | delivered                                        |
| about the report itself, such as 400, 409, 413 or 422            | not delivered, and not sent again                |
| any other, such as 401, 404, 429, 5xx or no answer in 10 seconds | sent again in the next hour, at most three sends |

After three sends the page asks an admin to correct the webhook URL or to save the settings again. Then the add-on sends
the report again.

A receiver can get a report twice when its answer is lost. It can drop the repeat by the report ID.

## What it does not do

- It does not send to a URL that is not https on a public host.
- It does not report a week that is not over. When the first save is before the chosen day and hour, the first report is
  of the week before the last full one, because the last full week is not due yet.
- It does not build a week with more than 50,000 time entries.
- It does not send a report of more than 1 MiB, which is about 5,000 projects and users together. The page shows the
  numbers and says that the message is too large. Projects chosen in the settings make it smaller.
- It does not round time to the workspace's rounding setting.
- It does not convert currencies, and it does not show cost or profit.
- It shows an ID in place of a name when Clockify does not let the add-on read the names.

## Tests

- [`tests/independent.test.ts`](tests/independent.test.ts) checks the promises above from the outside, with expected
  numbers worked out by hand.
- [`tests/report.test.ts`](tests/report.test.ts) checks the job on each store: one report for each week, the delivery
  and its repeats, refusals, hidden amounts, rate limits and removal.
- [`tests/settings.test.ts`](tests/settings.test.ts) checks each refused setting and the projects.
- [`tests/weeks.test.ts`](tests/weeks.test.ts) checks the due week, also across a clock change.

```sh
npm run verify   # types, spec, lint, format and all tests
npm run ready    # Marketplace readiness audit
```
