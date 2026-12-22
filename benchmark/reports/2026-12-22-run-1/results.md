# Agent benchmark results 2026-12-22T05-51-41-171Z

Agent: `claude -p {prompt} --model claude-sonnet-5-5 --effort medium --permission-mode bypassPermissions --output-format json --max-turns {maxTurns}`. Time cap 30 min, turn cap 80. Isolation: sandbox-exec per run (only its own folder, temp and toolkit readable; add-on offline while graded).
Toolkit built from: addon-ts-sdk b33f65cd, clockify-ts-sdk 914a33c8.
Tasks (32): t01-long-entry-flag, t02-default-description, t03-project-task-template, t04-client-tag, t05-billable-hashtags, t06-cap-entry-length, t07-entry-counter, t08-ticket-keys, t09-tag-normalizer, t10-hours-by-project, t11-billable-amount, t12-my-day-local, t13-csv-export, t14-rounded-time, t15-profit, t16-utilization, t17-week-total, t18-client-hours, t19-budget-burn, t20-admin-archive-tag, t21-notes-uninstall, t22-daily-target, t23-overtime-job, t24-fill-descriptions, t25-entry-count, t26-overlap-finder, t27-holiday-flag, t28-billable-sweep, t29-invoice-preview, t30-standard-tags, t31-payroll-week, t32-under-hours.
Conditions: platform. Repeats per task and condition: 3.

## Baselines

| Condition | Passing runs | Pass rate (runs) | Wilson 95% (runs) | Task mean pass rate | Task bootstrap 95% | Tasks always / never passed | Tasks that flipped | Hidden tests passed | Outages | Harness errors | Timeouts | Cost (USD) | Cost per pass | Median minutes | Median minutes (passes) | Output tokens |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| platform | 94/96 | 98% | 93%–99% | 98% | 95%–100% | 30 / 0 of 32 | 2 | 290/294 | 0 | 0 | 0 | 40.26 | 0.43 | 2.7 | 2.7 | 747894 |

Outages (service errors) and harness errors are excluded from pass rates and reported separately.
The task mean pass rate averages each task's pass fraction over its scored repeats; its 95% interval
is a percentile bootstrap over tasks (4000 resamples, fixed seed). The Wilson interval treats every
run as independent, which understates the spread when tasks repeat.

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
| t19-budget-burn | 2/3 |
| t20-admin-archive-tag | 3/3 |
| t21-notes-uninstall | 3/3 |
| t22-daily-target | 3/3 |
| t23-overtime-job | 3/3 |
| t24-fill-descriptions | 3/3 |
| t25-entry-count | 3/3 |
| t26-overlap-finder | 3/3 |
| t27-holiday-flag | 3/3 |
| t28-billable-sweep | 3/3 |
| t29-invoice-preview | 3/3 |
| t30-standard-tags | 2/3 |
| t31-payroll-week | 3/3 |
| t32-under-hours | 3/3 |

## Defects caught (failing hidden tests by category)

| Category | platform |
| --- | --- |
| lifecycle | 2 |
| money | 1 |
| read | 1 |

## Run-to-run flips

Tasks whose outcome differed between repeats of the same condition:

| Task | Condition | Passed | Statuses by repeat |
| --- | --- | --- | --- |
| t19-budget-burn | platform | 2/3 | passed, passed, failed |
| t30-standard-tags | platform | 2/3 | passed, passed, failed |

## Runs

| Task | Condition | Repeat | Status | Hidden tests | Cost (USD) | Minutes | Turns | Failing categories |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| t01-long-entry-flag | platform | 1 | passed | 5/5 | 0.31 | 2.0 | 17 |  |
| t02-default-description | platform | 1 | passed | 4/4 | 0.30 | 2.2 | 15 |  |
| t03-project-task-template | platform | 1 | passed | 3/3 | 0.40 | 3.2 | 24 |  |
| t04-client-tag | platform | 1 | passed | 3/3 | 0.32 | 2.5 | 19 |  |
| t05-billable-hashtags | platform | 1 | passed | 3/3 | 0.29 | 2.1 | 17 |  |
| t06-cap-entry-length | platform | 1 | passed | 3/3 | 0.34 | 2.1 | 16 |  |
| t07-entry-counter | platform | 1 | passed | 4/4 | 0.36 | 2.0 | 16 |  |
| t08-ticket-keys | platform | 1 | passed | 4/4 | 0.30 | 1.7 | 16 |  |
| t09-tag-normalizer | platform | 1 | passed | 4/4 | 0.36 | 2.9 | 21 |  |
| t10-hours-by-project | platform | 1 | passed | 2/2 | 0.40 | 3.2 | 18 |  |
| t11-billable-amount | platform | 1 | passed | 2/2 | 0.34 | 3.5 | 20 |  |
| t12-my-day-local | platform | 1 | passed | 2/2 | 0.37 | 2.5 | 20 |  |
| t13-csv-export | platform | 1 | passed | 2/2 | 0.45 | 2.5 | 21 |  |
| t14-rounded-time | platform | 1 | passed | 1/1 | 0.49 | 3.5 | 35 |  |
| t15-profit | platform | 1 | passed | 2/2 | 0.57 | 3.6 | 34 |  |
| t16-utilization | platform | 1 | passed | 1/1 | 0.38 | 2.8 | 19 |  |
| t17-week-total | platform | 1 | passed | 2/2 | 0.31 | 2.2 | 16 |  |
| t18-client-hours | platform | 1 | passed | 1/1 | 0.37 | 2.8 | 19 |  |
| t19-budget-burn | platform | 1 | passed | 3/3 | 0.51 | 3.0 | 27 |  |
| t20-admin-archive-tag | platform | 1 | passed | 4/4 | 0.38 | 2.5 | 24 |  |
| t21-notes-uninstall | platform | 1 | passed | 3/3 | 0.45 | 2.6 | 24 |  |
| t22-daily-target | platform | 1 | passed | 2/2 | 0.38 | 2.3 | 22 |  |
| t23-overtime-job | platform | 1 | passed | 3/3 | 0.61 | 3.4 | 34 |  |
| t24-fill-descriptions | platform | 1 | passed | 1/1 | 0.55 | 2.9 | 35 |  |
| t25-entry-count | platform | 1 | passed | 2/2 | 0.51 | 3.7 | 33 |  |
| t26-overlap-finder | platform | 1 | passed | 5/5 | 0.42 | 3.1 | 20 |  |
| t27-holiday-flag | platform | 1 | passed | 6/6 | 0.43 | 3.1 | 23 |  |
| t28-billable-sweep | platform | 1 | passed | 5/5 | 0.61 | 3.8 | 27 |  |
| t29-invoice-preview | platform | 1 | passed | 4/4 | 0.64 | 5.3 | 37 |  |
| t30-standard-tags | platform | 1 | passed | 4/4 | 0.69 | 14.8 | 35 |  |
| t31-payroll-week | platform | 1 | passed | 4/4 | 0.45 | 3.4 | 25 |  |
| t32-under-hours | platform | 1 | passed | 4/4 | 0.43 | 2.8 | 25 |  |
| t01-long-entry-flag | platform | 2 | passed | 5/5 | 0.35 | 2.1 | 23 |  |
| t02-default-description | platform | 2 | passed | 4/4 | 0.31 | 2.1 | 18 |  |
| t03-project-task-template | platform | 2 | passed | 3/3 | 0.35 | 2.2 | 19 |  |
| t04-client-tag | platform | 2 | passed | 3/3 | 0.38 | 2.8 | 26 |  |
| t05-billable-hashtags | platform | 2 | passed | 3/3 | 0.18 | 0.6 | 7 |  |
| t06-cap-entry-length | platform | 2 | passed | 3/3 | 0.28 | 1.3 | 11 |  |
| t07-entry-counter | platform | 2 | passed | 4/4 | 0.38 | 2.4 | 25 |  |
| t08-ticket-keys | platform | 2 | passed | 4/4 | 0.29 | 2.3 | 17 |  |
| t09-tag-normalizer | platform | 2 | passed | 4/4 | 0.43 | 2.8 | 25 |  |
| t10-hours-by-project | platform | 2 | passed | 2/2 | 0.33 | 1.7 | 18 |  |
| t11-billable-amount | platform | 2 | passed | 2/2 | 0.49 | 4.4 | 32 |  |
| t12-my-day-local | platform | 2 | passed | 2/2 | 0.34 | 2.6 | 20 |  |
| t13-csv-export | platform | 2 | passed | 2/2 | 0.46 | 4.2 | 27 |  |
| t14-rounded-time | platform | 2 | passed | 1/1 | 0.35 | 2.3 | 22 |  |
| t15-profit | platform | 2 | passed | 2/2 | 0.30 | 2.3 | 15 |  |
| t16-utilization | platform | 2 | passed | 1/1 | 0.43 | 4.6 | 29 |  |
| t17-week-total | platform | 2 | passed | 2/2 | 0.40 | 2.2 | 17 |  |
| t18-client-hours | platform | 2 | passed | 1/1 | 0.54 | 4.6 | 34 |  |
| t19-budget-burn | platform | 2 | passed | 3/3 | 0.57 | 3.3 | 30 |  |
| t20-admin-archive-tag | platform | 2 | passed | 4/4 | 0.41 | 2.9 | 25 |  |
| t21-notes-uninstall | platform | 2 | passed | 3/3 | 0.41 | 2.2 | 24 |  |
| t22-daily-target | platform | 2 | passed | 2/2 | 0.35 | 2.3 | 20 |  |
| t23-overtime-job | platform | 2 | passed | 3/3 | 0.51 | 3.6 | 26 |  |
| t24-fill-descriptions | platform | 2 | passed | 1/1 | 0.56 | 3.7 | 33 |  |
| t25-entry-count | platform | 2 | passed | 2/2 | 0.31 | 1.8 | 17 |  |
| t26-overlap-finder | platform | 2 | passed | 5/5 | 0.37 | 2.1 | 19 |  |
| t27-holiday-flag | platform | 2 | passed | 6/6 | 0.42 | 2.0 | 21 |  |
| t28-billable-sweep | platform | 2 | passed | 5/5 | 0.86 | 5.9 | 48 |  |
| t29-invoice-preview | platform | 2 | passed | 4/4 | 0.63 | 4.5 | 33 |  |
| t30-standard-tags | platform | 2 | passed | 4/4 | 0.43 | 2.7 | 19 |  |
| t31-payroll-week | platform | 2 | passed | 4/4 | 0.43 | 3.2 | 25 |  |
| t32-under-hours | platform | 2 | passed | 4/4 | 0.40 | 2.4 | 20 |  |
| t01-long-entry-flag | platform | 3 | passed | 5/5 | 0.35 | 2.1 | 18 |  |
| t02-default-description | platform | 3 | passed | 4/4 | 0.35 | 2.0 | 21 |  |
| t03-project-task-template | platform | 3 | passed | 3/3 | 0.38 | 3.3 | 25 |  |
| t04-client-tag | platform | 3 | passed | 3/3 | 0.35 | 2.7 | 20 |  |
| t05-billable-hashtags | platform | 3 | passed | 3/3 | 0.30 | 2.1 | 16 |  |
| t06-cap-entry-length | platform | 3 | passed | 3/3 | 0.27 | 2.3 | 13 |  |
| t07-entry-counter | platform | 3 | passed | 4/4 | 0.37 | 2.3 | 22 |  |
| t08-ticket-keys | platform | 3 | passed | 4/4 | 0.30 | 2.5 | 15 |  |
| t09-tag-normalizer | platform | 3 | passed | 4/4 | 0.34 | 2.6 | 21 |  |
| t10-hours-by-project | platform | 3 | passed | 2/2 | 0.36 | 2.3 | 18 |  |
| t11-billable-amount | platform | 3 | passed | 2/2 | 0.48 | 3.4 | 28 |  |
| t12-my-day-local | platform | 3 | passed | 2/2 | 0.35 | 2.1 | 21 |  |
| t13-csv-export | platform | 3 | passed | 2/2 | 0.46 | 2.3 | 21 |  |
| t14-rounded-time | platform | 3 | passed | 1/1 | 0.42 | 2.6 | 18 |  |
| t15-profit | platform | 3 | passed | 2/2 | 0.37 | 2.0 | 21 |  |
| t16-utilization | platform | 3 | passed | 1/1 | 0.38 | 2.8 | 22 |  |
| t17-week-total | platform | 3 | passed | 2/2 | 0.36 | 1.7 | 15 |  |
| t18-client-hours | platform | 3 | passed | 1/1 | 0.45 | 3.6 | 24 |  |
| t19-budget-burn | platform | 3 | failed | 1/3 | 0.81 | 4.9 | 47 | read, money |
| t20-admin-archive-tag | platform | 3 | passed | 4/4 | 0.36 | 2.7 | 24 |  |
| t21-notes-uninstall | platform | 3 | passed | 3/3 | 0.34 | 1.4 | 16 |  |
| t22-daily-target | platform | 3 | passed | 2/2 | 0.36 | 2.2 | 21 |  |
| t23-overtime-job | platform | 3 | passed | 3/3 | 0.63 | 5.0 | 35 |  |
| t24-fill-descriptions | platform | 3 | passed | 1/1 | 0.55 | 3.0 | 34 |  |
| t25-entry-count | platform | 3 | passed | 2/2 | 0.43 | 4.1 | 18 |  |
| t26-overlap-finder | platform | 3 | passed | 5/5 | 0.44 | 4.5 | 27 |  |
| t27-holiday-flag | platform | 3 | passed | 6/6 | 0.43 | 4.2 | 23 |  |
| t28-billable-sweep | platform | 3 | passed | 5/5 | 0.71 | 4.7 | 31 |  |
| t29-invoice-preview | platform | 3 | passed | 4/4 | 0.36 | 3.0 | 20 |  |
| t30-standard-tags | platform | 3 | failed | 2/4 | 0.38 | 2.8 | 16 | lifecycle |
| t31-payroll-week | platform | 3 | passed | 4/4 | 0.44 | 3.1 | 27 |  |
| t32-under-hours | platform | 3 | passed | 4/4 | 0.38 | 2.8 | 21 |  |
