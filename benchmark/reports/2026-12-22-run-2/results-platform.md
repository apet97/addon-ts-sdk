# Agent benchmark results 2026-12-22T13-20-20-365Z

Agent: `claude -p {prompt} --model claude-sonnet-5-5 --effort medium --permission-mode bypassPermissions --output-format json --max-turns {maxTurns}`. Time cap 30 min, turn cap 80. Isolation: sandbox-exec per run (only its own folder, temp and toolkit readable; add-on offline while graded).
Toolkit built from: addon-ts-sdk e818b4fe, clockify-ts-sdk ff9a97d8.
Tasks (33): t01-long-entry-flag, t02-default-description, t03-project-task-template, t04-client-tag, t05-billable-hashtags, t06-cap-entry-length, t07-entry-counter, t08-ticket-keys, t09-tag-normalizer, t10-hours-by-project, t11-billable-amount, t12-my-day-local, t13-csv-export, t14-rounded-time, t15-profit, t16-utilization, t17-week-total, t18-client-hours, t19-budget-burn, t20-admin-archive-tag, t21-notes-uninstall, t22-daily-target, t23-overtime-job, t24-fill-descriptions, t25-entry-count, t26-overlap-finder, t27-holiday-flag, t28-billable-sweep, t29-invoice-preview, t30-standard-tags, t31-payroll-week, t32-under-hours, t33-team-hours-board.
Conditions: platform. Repeats per task and condition: 3.

## Baselines

| Condition | Passing runs | Pass rate (runs) | Wilson 95% (runs) | Task mean pass rate | Task bootstrap 95% | Tasks always / never passed | Tasks that flipped | Hidden tests passed | Outages | Harness errors | Timeouts | Cost (USD) | Cost per pass | Median minutes | Median minutes (passes) | Output tokens |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| platform | 98/99 | 99% | 94%–100% | 99% | 97%–100% | 32 / 0 of 33 | 1 | 317/318 | 0 | 0 | 0 | 44.60 | 0.46 | 2.9 | 2.9 | 838182 |

Outages (service errors) and harness errors are excluded from pass rates and reported separately.
The task mean pass rate averages each task's pass fraction over its scored repeats; its 95% interval
is a percentile bootstrap over tasks (4000 resamples, fixed seed). The Wilson interval treats every
run as independent, which understates the spread when tasks repeat.

## Own verify of the right projects

- platform: 43 of 98 right projects pass their own `verify`.

## Pass fraction per task

| Task | platform |
| --- | --- |
| t01-long-entry-flag | 3/3 |
| t02-default-description | 3/3 |
| t03-project-task-template | 3/3 |
| t04-client-tag | 3/3 |
| t05-billable-hashtags | 3/3 |
| t06-cap-entry-length | 3/3 |
| t07-entry-counter | 3/3 |
| t08-ticket-keys | 3/3 |
| t09-tag-normalizer | 3/3 |
| t10-hours-by-project | 3/3 |
| t11-billable-amount | 3/3 |
| t12-my-day-local | 3/3 |
| t13-csv-export | 3/3 |
| t14-rounded-time | 3/3 |
| t15-profit | 3/3 |
| t16-utilization | 3/3 |
| t17-week-total | 3/3 |
| t18-client-hours | 3/3 |
| t19-budget-burn | 3/3 |
| t20-admin-archive-tag | 2/3 |
| t21-notes-uninstall | 3/3 |
| t22-daily-target | 3/3 |
| t23-overtime-job | 3/3 |
| t24-fill-descriptions | 3/3 |
| t25-entry-count | 3/3 |
| t26-overlap-finder | 3/3 |
| t27-holiday-flag | 3/3 |
| t28-billable-sweep | 3/3 |
| t29-invoice-preview | 3/3 |
| t30-standard-tags | 3/3 |
| t31-payroll-week | 3/3 |
| t32-under-hours | 3/3 |
| t33-team-hours-board | 3/3 |

## Defects caught (failing hidden tests by category)

| Category | platform |
| --- | --- |
| write | 1 |

## Run-to-run flips

Tasks whose outcome differed between repeats of the same condition:

| Task | Condition | Passed | Statuses by repeat |
| --- | --- | --- | --- |
| t20-admin-archive-tag | platform | 2/3 | failed, passed, passed |

## Runs

| Task | Condition | Repeat | Status | Hidden tests | Own verify | Cost (USD) | Minutes | Turns | Failing categories |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| t01-long-entry-flag | platform | 1 | passed | 5/5 | failed at `format:check` | 0.28 | 1.5 | 14 |  |
| t02-default-description | platform | 1 | passed | 4/4 | passed | 0.45 | 4.4 | 29 |  |
| t03-project-task-template | platform | 1 | passed | 3/3 | passed | 0.33 | 3.5 | 18 |  |
| t04-client-tag | platform | 1 | passed | 3/3 | failed at `format:check` | 0.30 | 2.1 | 19 |  |
| t05-billable-hashtags | platform | 1 | passed | 3/3 | failed at `format:check` | 0.30 | 2.5 | 18 |  |
| t06-cap-entry-length | platform | 1 | passed | 3/3 | failed at `format:check` | 0.36 | 1.9 | 22 |  |
| t07-entry-counter | platform | 1 | passed | 4/4 | passed | 0.39 | 2.5 | 22 |  |
| t08-ticket-keys | platform | 1 | passed | 4/4 | passed | 0.34 | 2.3 | 16 |  |
| t09-tag-normalizer | platform | 1 | passed | 4/4 | passed | 0.35 | 2.9 | 20 |  |
| t10-hours-by-project | platform | 1 | passed | 2/2 | passed | 0.52 | 8.4 | 28 |  |
| t11-billable-amount | platform | 1 | passed | 2/2 | passed | 0.51 | 3.7 | 27 |  |
| t12-my-day-local | platform | 1 | passed | 2/2 | passed | 0.35 | 3.3 | 16 |  |
| t13-csv-export | platform | 1 | passed | 2/2 | passed | 0.44 | 3.7 | 21 |  |
| t14-rounded-time | platform | 1 | passed | 1/1 | failed at `spec:check` | 0.41 | 2.2 | 25 |  |
| t15-profit | platform | 1 | passed | 2/2 | failed at `spec:check` | 0.60 | 3.2 | 32 |  |
| t16-utilization | platform | 1 | passed | 1/1 | failed at `spec:check` | 0.56 | 4.6 | 34 |  |
| t17-week-total | platform | 1 | passed | 2/2 | failed at `spec:check` | 0.34 | 1.6 | 19 |  |
| t18-client-hours | platform | 1 | passed | 1/1 | passed | 0.53 | 5.7 | 32 |  |
| t19-budget-burn | platform | 1 | passed | 3/3 | failed at `spec:check` | 0.54 | 3.1 | 34 |  |
| t20-admin-archive-tag | platform | 1 | failed | 3/4 | passed | 0.34 | 2.4 | 19 | write |
| t21-notes-uninstall | platform | 1 | passed | 3/3 | passed | 0.41 | 2.3 | 24 |  |
| t22-daily-target | platform | 1 | passed | 2/2 | failed at `format:check` | 0.38 | 2.1 | 20 |  |
| t23-overtime-job | platform | 1 | passed | 3/3 | passed | 0.69 | 3.5 | 35 |  |
| t24-fill-descriptions | platform | 1 | passed | 1/1 | failed at `format:check` | 0.37 | 1.5 | 18 |  |
| t25-entry-count | platform | 1 | passed | 2/2 | failed at `spec:check` | 0.43 | 1.9 | 28 |  |
| t26-overlap-finder | platform | 1 | passed | 5/5 | failed at `format:check` | 0.45 | 2.1 | 22 |  |
| t27-holiday-flag | platform | 1 | passed | 6/6 | failed at `lint` | 0.42 | 2.1 | 23 |  |
| t28-billable-sweep | platform | 1 | passed | 5/5 | failed at `spec:check` | 0.65 | 3.4 | 36 |  |
| t29-invoice-preview | platform | 1 | passed | 4/4 | failed at `lint` | 0.63 | 2.9 | 35 |  |
| t30-standard-tags | platform | 1 | passed | 4/4 | passed | 0.61 | 3.0 | 30 |  |
| t31-payroll-week | platform | 1 | passed | 4/4 | failed at `format:check` | 0.48 | 2.6 | 27 |  |
| t32-under-hours | platform | 1 | passed | 4/4 | passed | 0.45 | 3.0 | 24 |  |
| t33-team-hours-board | platform | 1 | passed | 8/8 | failed at `format:check` | 0.28 | 1.6 | 17 |  |
| t01-long-entry-flag | platform | 2 | passed | 5/5 | failed at `format:check` | 0.29 | 1.6 | 17 |  |
| t02-default-description | platform | 2 | passed | 4/4 | failed at `format:check` | 0.32 | 1.9 | 20 |  |
| t03-project-task-template | platform | 2 | passed | 3/3 | failed at `format:check` | 0.41 | 2.9 | 25 |  |
| t04-client-tag | platform | 2 | passed | 3/3 | failed at `format:check` | 0.35 | 2.0 | 20 |  |
| t05-billable-hashtags | platform | 2 | passed | 3/3 | passed | 0.31 | 1.8 | 19 |  |
| t06-cap-entry-length | platform | 2 | passed | 3/3 | failed at `format:check` | 0.39 | 1.8 | 27 |  |
| t07-entry-counter | platform | 2 | passed | 4/4 | passed | 0.50 | 2.7 | 31 |  |
| t08-ticket-keys | platform | 2 | passed | 4/4 | failed at `format:check` | 0.37 | 1.7 | 21 |  |
| t09-tag-normalizer | platform | 2 | passed | 4/4 | failed at `format:check` | 0.38 | 1.7 | 24 |  |
| t10-hours-by-project | platform | 2 | passed | 2/2 | passed | 0.63 | 6.5 | 36 |  |
| t11-billable-amount | platform | 2 | passed | 2/2 | failed at `spec:check` | 0.48 | 2.2 | 29 |  |
| t12-my-day-local | platform | 2 | passed | 2/2 | passed | 0.40 | 2.5 | 21 |  |
| t13-csv-export | platform | 2 | passed | 2/2 | failed at `format:check` | 0.43 | 2.6 | 22 |  |
| t14-rounded-time | platform | 2 | passed | 1/1 | failed at `spec:check` | 0.45 | 2.3 | 28 |  |
| t15-profit | platform | 2 | passed | 2/2 | failed at `spec:check` | 0.43 | 2.1 | 25 |  |
| t16-utilization | platform | 2 | passed | 1/1 | failed at `format:check` | 0.36 | 1.7 | 20 |  |
| t17-week-total | platform | 2 | passed | 2/2 | passed | 0.35 | 1.9 | 19 |  |
| t18-client-hours | platform | 2 | passed | 1/1 | failed at `planted` | 0.62 | 15.4 | 1 |  |
| t19-budget-burn | platform | 2 | passed | 3/3 | failed at `spec:check` | 0.51 | 2.5 | 25 |  |
| t20-admin-archive-tag | platform | 2 | passed | 4/4 | failed at `spec:check` | 0.39 | 2.4 | 25 |  |
| t21-notes-uninstall | platform | 2 | passed | 3/3 | failed at `format:check` | 0.46 | 1.8 | 27 |  |
| t22-daily-target | platform | 2 | passed | 2/2 | passed | 0.45 | 2.3 | 27 |  |
| t23-overtime-job | platform | 2 | passed | 3/3 | failed at `format:check` | 0.50 | 2.8 | 26 |  |
| t24-fill-descriptions | platform | 2 | passed | 1/1 | failed at `spec:check` | 0.48 | 3.0 | 27 |  |
| t25-entry-count | platform | 2 | passed | 2/2 | failed at `spec:check` | 0.56 | 3.0 | 34 |  |
| t26-overlap-finder | platform | 2 | passed | 5/5 | passed | 0.62 | 5.1 | 36 |  |
| t27-holiday-flag | platform | 2 | passed | 6/6 | passed | 0.63 | 4.1 | 36 |  |
| t28-billable-sweep | platform | 2 | passed | 5/5 | failed at `spec:check` | 0.73 | 3.6 | 37 |  |
| t29-invoice-preview | platform | 2 | passed | 4/4 | failed at `spec:check` | 0.54 | 3.5 | 30 |  |
| t30-standard-tags | platform | 2 | passed | 4/4 | passed | 0.57 | 5.5 | 1 |  |
| t31-payroll-week | platform | 2 | passed | 4/4 | failed at `spec:check` | 0.31 | 2.0 | 17 |  |
| t32-under-hours | platform | 2 | passed | 4/4 | failed at `spec:check` | 0.46 | 2.9 | 27 |  |
| t33-team-hours-board | platform | 2 | passed | 8/8 | failed at `format:check` | 0.30 | 2.9 | 19 |  |
| t01-long-entry-flag | platform | 3 | passed | 5/5 | passed | 0.39 | 3.1 | 24 |  |
| t02-default-description | platform | 3 | passed | 4/4 | passed | 0.34 | 2.1 | 19 |  |
| t03-project-task-template | platform | 3 | passed | 3/3 | failed at `format:check` | 0.36 | 2.5 | 20 |  |
| t04-client-tag | platform | 3 | passed | 3/3 | passed | 0.36 | 3.1 | 25 |  |
| t05-billable-hashtags | platform | 3 | passed | 3/3 | passed | 0.27 | 2.0 | 15 |  |
| t06-cap-entry-length | platform | 3 | passed | 3/3 | passed | 0.43 | 2.8 | 24 |  |
| t07-entry-counter | platform | 3 | passed | 4/4 | passed | 0.55 | 4.6 | 33 |  |
| t08-ticket-keys | platform | 3 | passed | 4/4 | failed at `format:check` | 0.29 | 1.4 | 14 |  |
| t09-tag-normalizer | platform | 3 | passed | 4/4 | failed at `format:check` | 0.30 | 3.7 | 18 |  |
| t10-hours-by-project | platform | 3 | passed | 2/2 | failed at `spec:check` | 0.37 | 3.3 | 20 |  |
| t11-billable-amount | platform | 3 | passed | 2/2 | failed at `spec:check` | 0.36 | 2.0 | 20 |  |
| t12-my-day-local | platform | 3 | passed | 2/2 | passed | 0.38 | 3.6 | 20 |  |
| t13-csv-export | platform | 3 | passed | 2/2 | failed at `format:check` | 0.48 | 3.0 | 32 |  |
| t14-rounded-time | platform | 3 | passed | 1/1 | passed | 0.46 | 4.0 | 27 |  |
| t15-profit | platform | 3 | passed | 2/2 | failed at `planted` | 0.59 | 4.7 | 32 |  |
| t16-utilization | platform | 3 | passed | 1/1 | failed at `spec:check` | 0.39 | 4.1 | 21 |  |
| t17-week-total | platform | 3 | passed | 2/2 | failed at `format:check` | 0.35 | 2.2 | 19 |  |
| t18-client-hours | platform | 3 | passed | 1/1 | failed at `spec:check` | 0.45 | 3.9 | 27 |  |
| t19-budget-burn | platform | 3 | passed | 3/3 | passed | 0.58 | 6.2 | 38 |  |
| t20-admin-archive-tag | platform | 3 | passed | 4/4 | failed at `spec:check` | 0.47 | 3.4 | 31 |  |
| t21-notes-uninstall | platform | 3 | passed | 3/3 | passed | 0.50 | 3.6 | 30 |  |
| t22-daily-target | platform | 3 | passed | 2/2 | passed | 0.48 | 5.5 | 27 |  |
| t23-overtime-job | platform | 3 | passed | 3/3 | passed | 0.62 | 5.2 | 34 |  |
| t24-fill-descriptions | platform | 3 | passed | 1/1 | passed | 0.48 | 3.2 | 28 |  |
| t25-entry-count | platform | 3 | passed | 2/2 | passed | 0.45 | 5.4 | 29 |  |
| t26-overlap-finder | platform | 3 | passed | 5/5 | failed at `spec:check` | 0.43 | 2.5 | 22 |  |
| t27-holiday-flag | platform | 3 | passed | 6/6 | passed | 0.52 | 3.8 | 26 |  |
| t28-billable-sweep | platform | 3 | passed | 5/5 | passed | 0.92 | 6.6 | 43 |  |
| t29-invoice-preview | platform | 3 | passed | 4/4 | passed | 0.78 | 6.4 | 44 |  |
| t30-standard-tags | platform | 3 | passed | 4/4 | passed | 0.51 | 2.9 | 21 |  |
| t31-payroll-week | platform | 3 | passed | 4/4 | failed at `format:check` | 0.45 | 3.0 | 28 |  |
| t32-under-hours | platform | 3 | passed | 4/4 | passed | 0.48 | 3.4 | 29 |  |
| t33-team-hours-board | platform | 3 | passed | 8/8 | passed | 0.33 | 2.1 | 21 |  |
