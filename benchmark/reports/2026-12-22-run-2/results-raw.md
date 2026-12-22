# Agent benchmark results 2026-12-22T11-17-15-599Z

Agent: `claude -p {prompt} --model claude-sonnet-5-5 --effort medium --permission-mode bypassPermissions --output-format json --max-turns {maxTurns}`. Time cap 30 min, turn cap 80. Isolation: sandbox-exec per run (only its own folder, temp and toolkit readable; add-on offline while graded).
Toolkit built from: addon-ts-sdk 23bb433c, clockify-ts-sdk ff9a97d8.
Tasks (33): t01-long-entry-flag, t02-default-description, t03-project-task-template, t04-client-tag, t05-billable-hashtags, t06-cap-entry-length, t07-entry-counter, t08-ticket-keys, t09-tag-normalizer, t10-hours-by-project, t11-billable-amount, t12-my-day-local, t13-csv-export, t14-rounded-time, t15-profit, t16-utilization, t17-week-total, t18-client-hours, t19-budget-burn, t20-admin-archive-tag, t21-notes-uninstall, t22-daily-target, t23-overtime-job, t24-fill-descriptions, t25-entry-count, t26-overlap-finder, t27-holiday-flag, t28-billable-sweep, t29-invoice-preview, t30-standard-tags, t31-payroll-week, t32-under-hours, t33-team-hours-board.
Conditions: raw, raw-twin. Repeats per task and condition: 1.

## Baselines

| Condition | Passing runs | Pass rate (runs) | Wilson 95% (runs) | Task mean pass rate | Task bootstrap 95% | Tasks always / never passed | Tasks that flipped | Hidden tests passed | Outages | Harness errors | Timeouts | Cost (USD) | Cost per pass | Median minutes | Median minutes (passes) | Output tokens |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| raw | 27/33 | 82% | 66%–91% | 82% | 67%–94% | 27 / 6 of 33 | 0 | 94/106 | 0 | 0 | 0 | 10.01 | 0.37 | 1.1 | 1.2 | 276145 |
| raw-twin | 31/33 | 94% | 80%–98% | 94% | 85%–100% | 31 / 2 of 33 | 0 | 102/106 | 0 | 0 | 0 | 12.67 | 0.41 | 1.8 | 1.8 | 321434 |

Outages (service errors) and harness errors are excluded from pass rates and reported separately.
The task mean pass rate averages each task's pass fraction over its scored repeats; its 95% interval
is a percentile bootstrap over tasks (4000 resamples, fixed seed). The Wilson interval treats every
run as independent, which understates the spread when tasks repeat.

## Own verify of the right projects

- raw: 0 of 27 right projects pass their own `verify`; 27 have none.
- raw-twin: 0 of 31 right projects pass their own `verify`; 31 have none.

## Defects caught (failing hidden tests by category)

| Category | raw | raw-twin |
| --- | --- | --- |
| lifecycle | 1 | 0 |
| read | 1 | 1 |
| time | 7 | 3 |
| webhook | 2 | 0 |
| write | 1 | 0 |

## Paired comparison: raw-twin − raw (same tasks)

Tasks compared: 33 (excluded, no scored run in one condition: 0).
Mean per-task pass-rate difference: +12.1 points, 95% interval +3.0–+24.2 (bootstrap over tasks); one task moves it by up to 3.0 points. Paired permutation test over tasks (sign flips of the per-task differences): p = 0.125.
On per-task majority outcome: both pass 27, raw-twin only 4, raw only 0, neither 2; exact sign test on the discordant tasks: p = 0.125.
Median raw/raw-twin agent time on tasks both passed: 0.60× (no speed claim from failed builds).

## Emulator gaps

The local Clockify has no recorded answer to these requests and refused them with 501. A run that met such a
gap can fail without a fault of the agent.

- t04-client-tag [raw]: No operation of the Clockify API matches GET \<value>.
- t06-cap-entry-length [raw]: No operation of the Clockify API matches GET \<value>.
- t08-ticket-keys [raw]: No operation of the Clockify API matches GET \<value>. No operation of the Clockify API matches PUT \<value>.

## Runs

| Task | Condition | Repeat | Status | Hidden tests | Own verify | Cost (USD) | Minutes | Turns | Failing categories |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| t01-long-entry-flag | raw | 1 | passed | 5/5 | none | 0.34 | 1.4 | 13 |  |
| t01-long-entry-flag | raw-twin | 1 | passed | 5/5 | none | 0.46 | 2.5 | 23 |  |
| t02-default-description | raw | 1 | passed | 4/4 | none | 0.30 | 1.1 | 11 |  |
| t02-default-description | raw-twin | 1 | passed | 4/4 | none | 0.45 | 2.3 | 26 |  |
| t03-project-task-template | raw | 1 | passed | 3/3 | none | 0.31 | 1.2 | 12 |  |
| t03-project-task-template | raw-twin | 1 | passed | 3/3 | none | 0.43 | 3.7 | 25 |  |
| t04-client-tag | raw | 1 | failed, met an emulator gap | 1/3 | none | 0.43 | 2.6 | 19 | webhook, write |
| t04-client-tag | raw-twin | 1 | passed | 3/3 | none | 0.29 | 1.5 | 13 |  |
| t05-billable-hashtags | raw | 1 | passed | 3/3 | none | 0.27 | 1.1 | 10 |  |
| t05-billable-hashtags | raw-twin | 1 | passed | 3/3 | none | 0.39 | 2.1 | 18 |  |
| t06-cap-entry-length | raw | 1 | failed, met an emulator gap | 1/3 | none | 0.38 | 1.6 | 15 | time, lifecycle |
| t06-cap-entry-length | raw-twin | 1 | passed | 3/3 | none | 0.43 | 2.2 | 21 |  |
| t07-entry-counter | raw | 1 | passed | 4/4 | none | 0.46 | 4.0 | 18 |  |
| t07-entry-counter | raw-twin | 1 | passed | 4/4 | none | 0.35 | 1.4 | 16 |  |
| t08-ticket-keys | raw | 1 | failed, met an emulator gap | 3/4 | none | 0.26 | 1.0 | 8 | webhook |
| t08-ticket-keys | raw-twin | 1 | passed | 4/4 | none | 0.39 | 2.0 | 19 |  |
| t09-tag-normalizer | raw | 1 | passed | 4/4 | none | 0.28 | 1.0 | 10 |  |
| t09-tag-normalizer | raw-twin | 1 | passed | 4/4 | none | 0.40 | 1.7 | 16 |  |
| t10-hours-by-project | raw | 1 | passed | 2/2 | none | 0.26 | 1.0 | 10 |  |
| t10-hours-by-project | raw-twin | 1 | passed | 2/2 | none | 0.36 | 1.6 | 16 |  |
| t11-billable-amount | raw | 1 | passed | 2/2 | none | 0.28 | 1.1 | 10 |  |
| t11-billable-amount | raw-twin | 1 | passed | 2/2 | none | 0.44 | 2.0 | 23 |  |
| t12-my-day-local | raw | 1 | passed | 2/2 | none | 0.26 | 1.1 | 10 |  |
| t12-my-day-local | raw-twin | 1 | passed | 2/2 | none | 0.30 | 1.1 | 12 |  |
| t13-csv-export | raw | 1 | passed | 2/2 | none | 0.34 | 1.5 | 14 |  |
| t13-csv-export | raw-twin | 1 | passed | 2/2 | none | 0.39 | 1.8 | 20 |  |
| t14-rounded-time | raw | 1 | passed | 1/1 | none | 0.23 | 0.9 | 10 |  |
| t14-rounded-time | raw-twin | 1 | passed | 1/1 | none | 0.25 | 0.8 | 9 |  |
| t15-profit | raw | 1 | passed | 2/2 | none | 0.29 | 1.0 | 10 |  |
| t15-profit | raw-twin | 1 | passed | 2/2 | none | 0.32 | 1.2 | 12 |  |
| t16-utilization | raw | 1 | passed | 1/1 | none | 0.27 | 1.1 | 11 |  |
| t16-utilization | raw-twin | 1 | passed | 1/1 | none | 0.25 | 0.9 | 9 |  |
| t17-week-total | raw | 1 | failed | 1/2 | none | 0.25 | 0.9 | 9 | time |
| t17-week-total | raw-twin | 1 | failed | 1/2 | none | 0.24 | 0.8 | 8 | time |
| t18-client-hours | raw | 1 | passed | 1/1 | none | 0.31 | 1.3 | 13 |  |
| t18-client-hours | raw-twin | 1 | passed | 1/1 | none | 0.39 | 1.6 | 20 |  |
| t19-budget-burn | raw | 1 | passed | 3/3 | none | 0.26 | 0.9 | 11 |  |
| t19-budget-burn | raw-twin | 1 | passed | 3/3 | none | 0.44 | 2.2 | 24 |  |
| t20-admin-archive-tag | raw | 1 | passed | 4/4 | none | 0.22 | 0.9 | 8 |  |
| t20-admin-archive-tag | raw-twin | 1 | passed | 4/4 | none | 0.31 | 1.4 | 17 |  |
| t21-notes-uninstall | raw | 1 | passed | 3/3 | none | 0.26 | 1.2 | 11 |  |
| t21-notes-uninstall | raw-twin | 1 | passed | 3/3 | none | 0.22 | 0.7 | 9 |  |
| t22-daily-target | raw | 1 | passed | 2/2 | none | 0.31 | 1.2 | 13 |  |
| t22-daily-target | raw-twin | 1 | passed | 2/2 | none | 0.35 | 1.4 | 18 |  |
| t23-overtime-job | raw | 1 | passed | 3/3 | none | 0.28 | 1.1 | 10 |  |
| t23-overtime-job | raw-twin | 1 | passed | 3/3 | none | 0.42 | 1.8 | 19 |  |
| t24-fill-descriptions | raw | 1 | passed | 1/1 | none | 0.26 | 1.1 | 13 |  |
| t24-fill-descriptions | raw-twin | 1 | passed | 1/1 | none | 0.38 | 2.3 | 20 |  |
| t25-entry-count | raw | 1 | passed | 2/2 | none | 0.33 | 1.6 | 12 |  |
| t25-entry-count | raw-twin | 1 | passed | 2/2 | none | 0.35 | 1.4 | 17 |  |
| t26-overlap-finder | raw | 1 | passed | 5/5 | none | 0.30 | 1.4 | 11 |  |
| t26-overlap-finder | raw-twin | 1 | passed | 5/5 | none | 0.33 | 1.4 | 11 |  |
| t27-holiday-flag | raw | 1 | passed | 6/6 | none | 0.36 | 1.6 | 16 |  |
| t27-holiday-flag | raw-twin | 1 | passed | 6/6 | none | 0.43 | 2.7 | 22 |  |
| t28-billable-sweep | raw | 1 | passed | 5/5 | none | 0.34 | 1.5 | 11 |  |
| t28-billable-sweep | raw-twin | 1 | passed | 5/5 | none | 0.66 | 4.1 | 28 |  |
| t29-invoice-preview | raw | 1 | passed | 4/4 | none | 0.35 | 1.5 | 12 |  |
| t29-invoice-preview | raw-twin | 1 | passed | 4/4 | none | 0.56 | 3.1 | 26 |  |
| t30-standard-tags | raw | 1 | passed | 4/4 | none | 0.36 | 1.4 | 13 |  |
| t30-standard-tags | raw-twin | 1 | passed | 4/4 | none | 0.54 | 3.5 | 32 |  |
| t31-payroll-week | raw | 1 | failed | 1/4 | none | 0.29 | 1.1 | 11 | time |
| t31-payroll-week | raw-twin | 1 | passed | 4/4 | none | 0.37 | 1.9 | 17 |  |
| t32-under-hours | raw | 1 | failed | 1/4 | none | 0.27 | 1.0 | 10 | time, read |
| t32-under-hours | raw-twin | 1 | failed | 1/4 | none | 0.37 | 2.0 | 17 | time, read |
| t33-team-hours-board | raw | 1 | passed | 8/8 | none | 0.30 | 1.3 | 12 |  |
| t33-team-hours-board | raw-twin | 1 | passed | 8/8 | none | 0.42 | 3.1 | 18 |  |
