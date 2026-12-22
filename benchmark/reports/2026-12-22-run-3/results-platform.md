# Agent benchmark results 2026-12-22T20-37-24-743Z

Agent: `claude -p {prompt} --model claude-sonnet-5-5 --effort medium --permission-mode bypassPermissions --output-format json --max-turns {maxTurns}`. Time cap 30 min, turn cap 80. Isolation: sandbox-exec per run (only its own folder, temp and toolkit readable; add-on offline while graded).
Toolkit built from: addon-ts-sdk f4547b93, clockify-ts-sdk a0a89c35.
Tasks (33): t01-long-entry-flag, t02-default-description, t03-project-task-template, t04-client-tag, t05-billable-hashtags, t06-cap-entry-length, t07-entry-counter, t08-ticket-keys, t09-tag-normalizer, t10-hours-by-project, t11-billable-amount, t12-my-day-local, t13-csv-export, t14-rounded-time, t15-profit, t16-utilization, t17-week-total, t18-client-hours, t19-budget-burn, t20-admin-archive-tag, t21-notes-uninstall, t22-daily-target, t23-overtime-job, t24-fill-descriptions, t25-entry-count, t26-overlap-finder, t27-holiday-flag, t28-billable-sweep, t29-invoice-preview, t30-standard-tags, t31-payroll-week, t32-under-hours, t33-team-hours-board.
Conditions: platform. Repeats per task and condition: 2.

## Baselines

| Condition | Passing runs | Pass rate (runs) | Wilson 95% (runs) | Task mean pass rate | Task bootstrap 95% | Tasks always / never passed | Tasks that flipped | Hidden tests passed | Outages | Harness errors | Timeouts | Cost (USD) | Cost per pass | Median minutes | Median minutes (passes) | Output tokens |
| --------- | ------------ | ---------------- | ----------------- | ------------------- | ------------------ | --------------------------- | ------------------ | ------------------- | ------- | -------------- | -------- | ---------- | ------------- | -------------- | ----------------------- | ------------- |
| platform  | 66/66        | 100%             | 94%–100%          | 100%                | 100%–100%          | 33 / 0 of 33                | 0                  | 212/212             | 0       | 0              | 0        | 30.80      | 0.47          | 2.9            | 2.9                     | 582916        |

Outages (service errors) and harness errors are excluded from pass rates and reported separately.
The task mean pass rate averages each task's pass fraction over its scored repeats; its 95% interval
is a percentile bootstrap over tasks (4000 resamples, fixed seed). The Wilson interval treats every
run as independent, which understates the spread when tasks repeat.

## Own verify of the right projects

- platform: 66 of 66 right projects pass their own `verify`.

## Pass fraction per task

| Task                      | platform |
| ------------------------- | -------- |
| t01-long-entry-flag       | 2/2      |
| t02-default-description   | 2/2      |
| t03-project-task-template | 2/2      |
| t04-client-tag            | 2/2      |
| t05-billable-hashtags     | 2/2      |
| t06-cap-entry-length      | 2/2      |
| t07-entry-counter         | 2/2      |
| t08-ticket-keys           | 2/2      |
| t09-tag-normalizer        | 2/2      |
| t10-hours-by-project      | 2/2      |
| t11-billable-amount       | 2/2      |
| t12-my-day-local          | 2/2      |
| t13-csv-export            | 2/2      |
| t14-rounded-time          | 2/2      |
| t15-profit                | 2/2      |
| t16-utilization           | 2/2      |
| t17-week-total            | 2/2      |
| t18-client-hours          | 2/2      |
| t19-budget-burn           | 2/2      |
| t20-admin-archive-tag     | 2/2      |
| t21-notes-uninstall       | 2/2      |
| t22-daily-target          | 2/2      |
| t23-overtime-job          | 2/2      |
| t24-fill-descriptions     | 2/2      |
| t25-entry-count           | 2/2      |
| t26-overlap-finder        | 2/2      |
| t27-holiday-flag          | 2/2      |
| t28-billable-sweep        | 2/2      |
| t29-invoice-preview       | 2/2      |
| t30-standard-tags         | 2/2      |
| t31-payroll-week          | 2/2      |
| t32-under-hours           | 2/2      |
| t33-team-hours-board      | 2/2      |

## Defects caught (failing hidden tests by category)

| Category | platform |
| -------- | -------- |

## Run-to-run flips

No task changed outcome between repeats.

## Runs

| Task                      | Condition | Repeat | Status | Hidden tests | Own verify | Cost (USD) | Minutes | Turns | Failing categories |
| ------------------------- | --------- | ------ | ------ | ------------ | ---------- | ---------- | ------- | ----- | ------------------ |
| t01-long-entry-flag       | platform  | 1      | passed | 5/5          | passed     | 0.38       | 2.4     | 20    |                    |
| t02-default-description   | platform  | 1      | passed | 4/4          | passed     | 0.37       | 1.7     | 20    |                    |
| t03-project-task-template | platform  | 1      | passed | 3/3          | passed     | 0.34       | 1.5     | 18    |                    |
| t04-client-tag            | platform  | 1      | passed | 3/3          | passed     | 0.35       | 1.8     | 21    |                    |
| t05-billable-hashtags     | platform  | 1      | passed | 3/3          | passed     | 0.36       | 2.4     | 20    |                    |
| t06-cap-entry-length      | platform  | 1      | passed | 3/3          | passed     | 0.31       | 2.0     | 15    |                    |
| t07-entry-counter         | platform  | 1      | passed | 4/4          | passed     | 0.47       | 2.8     | 27    |                    |
| t08-ticket-keys           | platform  | 1      | passed | 4/4          | passed     | 0.38       | 2.5     | 21    |                    |
| t09-tag-normalizer        | platform  | 1      | passed | 4/4          | passed     | 0.38       | 2.4     | 20    |                    |
| t10-hours-by-project      | platform  | 1      | passed | 2/2          | passed     | 0.44       | 3.9     | 24    |                    |
| t11-billable-amount       | platform  | 1      | passed | 2/2          | passed     | 0.46       | 3.0     | 26    |                    |
| t12-my-day-local          | platform  | 1      | passed | 2/2          | passed     | 0.40       | 4.0     | 21    |                    |
| t13-csv-export            | platform  | 1      | passed | 2/2          | passed     | 0.33       | 2.0     | 14    |                    |
| t14-rounded-time          | platform  | 1      | passed | 1/1          | passed     | 0.33       | 2.9     | 18    |                    |
| t15-profit                | platform  | 1      | passed | 2/2          | passed     | 0.55       | 5.7     | 32    |                    |
| t16-utilization           | platform  | 1      | passed | 1/1          | passed     | 0.34       | 2.1     | 15    |                    |
| t17-week-total            | platform  | 1      | passed | 2/2          | passed     | 0.31       | 2.4     | 16    |                    |
| t18-client-hours          | platform  | 1      | passed | 1/1          | passed     | 0.49       | 3.4     | 27    |                    |
| t19-budget-burn           | platform  | 1      | passed | 3/3          | passed     | 0.47       | 2.3     | 25    |                    |
| t20-admin-archive-tag     | platform  | 1      | passed | 4/4          | passed     | 0.35       | 2.1     | 21    |                    |
| t21-notes-uninstall       | platform  | 1      | passed | 3/3          | passed     | 0.44       | 2.2     | 24    |                    |
| t22-daily-target          | platform  | 1      | passed | 2/2          | passed     | 0.43       | 3.7     | 25    |                    |
| t23-overtime-job          | platform  | 1      | passed | 3/3          | passed     | 0.60       | 3.9     | 32    |                    |
| t24-fill-descriptions     | platform  | 1      | passed | 1/1          | passed     | 0.41       | 2.7     | 22    |                    |
| t25-entry-count           | platform  | 1      | passed | 2/2          | passed     | 0.43       | 4.2     | 26    |                    |
| t26-overlap-finder        | platform  | 1      | passed | 5/5          | passed     | 0.52       | 3.2     | 29    |                    |
| t27-holiday-flag          | platform  | 1      | passed | 6/6          | passed     | 0.56       | 2.7     | 29    |                    |
| t28-billable-sweep        | platform  | 1      | passed | 5/5          | passed     | 0.52       | 3.6     | 25    |                    |
| t29-invoice-preview       | platform  | 1      | passed | 4/4          | passed     | 0.84       | 6.0     | 43    |                    |
| t30-standard-tags         | platform  | 1      | passed | 4/4          | passed     | 0.64       | 3.3     | 30    |                    |
| t31-payroll-week          | platform  | 1      | passed | 4/4          | passed     | 0.49       | 3.4     | 30    |                    |
| t32-under-hours           | platform  | 1      | passed | 4/4          | passed     | 0.45       | 5.1     | 26    |                    |
| t33-team-hours-board      | platform  | 1      | passed | 8/8          | passed     | 0.61       | 8.0     | 39    |                    |
| t01-long-entry-flag       | platform  | 2      | passed | 5/5          | passed     | 0.34       | 2.4     | 19    |                    |
| t02-default-description   | platform  | 2      | passed | 4/4          | passed     | 0.30       | 1.8     | 17    |                    |
| t03-project-task-template | platform  | 2      | passed | 3/3          | passed     | 0.39       | 1.7     | 21    |                    |
| t04-client-tag            | platform  | 2      | passed | 3/3          | passed     | 0.35       | 1.8     | 18    |                    |
| t05-billable-hashtags     | platform  | 2      | passed | 3/3          | passed     | 0.38       | 2.7     | 21    |                    |
| t06-cap-entry-length      | platform  | 2      | passed | 3/3          | passed     | 0.41       | 2.5     | 21    |                    |
| t07-entry-counter         | platform  | 2      | passed | 4/4          | passed     | 0.40       | 2.1     | 24    |                    |
| t08-ticket-keys           | platform  | 2      | passed | 4/4          | passed     | 0.37       | 1.7     | 18    |                    |
| t09-tag-normalizer        | platform  | 2      | passed | 4/4          | passed     | 0.37       | 2.6     | 23    |                    |
| t10-hours-by-project      | platform  | 2      | passed | 2/2          | passed     | 0.68       | 6.9     | 36    |                    |
| t11-billable-amount       | platform  | 2      | passed | 2/2          | passed     | 0.56       | 5.1     | 29    |                    |
| t12-my-day-local          | platform  | 2      | passed | 2/2          | passed     | 0.40       | 3.8     | 21    |                    |
| t13-csv-export            | platform  | 2      | passed | 2/2          | passed     | 0.48       | 4.2     | 24    |                    |
| t14-rounded-time          | platform  | 2      | passed | 1/1          | passed     | 0.43       | 4.0     | 24    |                    |
| t15-profit                | platform  | 2      | passed | 2/2          | passed     | 0.53       | 3.5     | 27    |                    |
| t16-utilization           | platform  | 2      | passed | 1/1          | passed     | 0.47       | 3.6     | 27    |                    |
| t17-week-total            | platform  | 2      | passed | 2/2          | passed     | 0.35       | 2.5     | 20    |                    |
| t18-client-hours          | platform  | 2      | passed | 1/1          | passed     | 0.73       | 4.7     | 39    |                    |
| t19-budget-burn           | platform  | 2      | passed | 3/3          | passed     | 0.49       | 2.4     | 27    |                    |
| t20-admin-archive-tag     | platform  | 2      | passed | 4/4          | passed     | 0.34       | 1.8     | 18    |                    |
| t21-notes-uninstall       | platform  | 2      | passed | 3/3          | passed     | 0.40       | 2.0     | 25    |                    |
| t22-daily-target          | platform  | 2      | passed | 2/2          | passed     | 0.37       | 2.3     | 20    |                    |
| t23-overtime-job          | platform  | 2      | passed | 3/3          | passed     | 0.66       | 5.3     | 36    |                    |
| t24-fill-descriptions     | platform  | 2      | passed | 1/1          | passed     | 0.47       | 4.0     | 27    |                    |
| t25-entry-count           | platform  | 2      | passed | 2/2          | passed     | 0.43       | 4.5     | 26    |                    |
| t26-overlap-finder        | platform  | 2      | passed | 5/5          | passed     | 0.64       | 4.1     | 33    |                    |
| t27-holiday-flag          | platform  | 2      | passed | 6/6          | passed     | 0.58       | 3.0     | 30    |                    |
| t28-billable-sweep        | platform  | 2      | passed | 5/5          | passed     | 0.93       | 6.8     | 38    |                    |
| t29-invoice-preview       | platform  | 2      | passed | 4/4          | passed     | 0.93       | 5.8     | 55    |                    |
| t30-standard-tags         | platform  | 2      | passed | 4/4          | passed     | 0.73       | 3.3     | 39    |                    |
| t31-payroll-week          | platform  | 2      | passed | 4/4          | passed     | 0.48       | 3.0     | 29    |                    |
| t32-under-hours           | platform  | 2      | passed | 4/4          | passed     | 0.39       | 3.8     | 23    |                    |
| t33-team-hours-board      | platform  | 2      | passed | 8/8          | passed     | 0.32       | 2.1     | 17    |                    |
