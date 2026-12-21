# Agent benchmark results 2026-12-21T16-47-12-133Z

Agent: `claude -p {prompt} --model claude-sonnet-5-5 --effort medium --permission-mode bypassPermissions --output-format json --max-turns {maxTurns}`. Time cap 30 min, turn cap 80. Isolation: sandbox-exec per run (only its own folder, temp and toolkit readable; add-on offline while graded).
Toolkit built from: addon-ts-sdk a7e07ec, clockify-ts-sdk d25d6c9e.
Tasks (13): t01-long-entry-flag, t02-default-description, t03-project-task-template, t04-client-tag, t05-billable-hashtags, t06-cap-entry-length, t07-entry-counter, t08-ticket-keys, t09-tag-normalizer, t10-hours-by-project, t11-billable-amount, t13-csv-export, t14-rounded-time.
Conditions: platform. Repeats per task and condition: 1.

## Baselines

| Condition | Passing runs | Pass rate (runs) | Wilson 95% (runs) | Task mean pass rate | Task bootstrap 95% | Tasks always / never passed | Tasks that flipped | Hidden tests passed | Outages | Harness errors | Timeouts | Cost (USD) | Cost per pass | Median minutes | Median minutes (passes) | Output tokens |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| platform | 11/13 | 85% | 58%–96% | 85% | 62%–100% | 11 / 2 of 13 | 0 | 35/40 | 0 | 0 | 0 | 4.62 | 0.42 | 1.5 | 1.7 | 93174 |

Outages (service errors) and harness errors are excluded from pass rates and reported separately.
The task mean pass rate averages each task's pass fraction over its scored repeats; its 95% interval
is a percentile bootstrap over tasks (4000 resamples, fixed seed). The Wilson interval treats every
run as independent, which understates the spread when tasks repeat.

## Defects caught (failing hidden tests by category)

| Category | platform |
| --- | --- |
| setup | 4 |
| write | 1 |

## Runs

| Task | Condition | Repeat | Status | Hidden tests | Cost (USD) | Minutes | Turns | Failing categories |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| t01-long-entry-flag | platform | 1 | passed | 5/5 | 0.31 | 1.4 | 17 |  |
| t02-default-description | platform | 1 | failed | 0/4 | 0.32 | 1.5 | 19 | setup |
| t03-project-task-template | platform | 1 | passed | 3/3 | 0.33 | 1.7 | 17 |  |
| t04-client-tag | platform | 1 | passed | 3/3 | 0.27 | 1.1 | 16 |  |
| t05-billable-hashtags | platform | 1 | passed | 3/3 | 0.27 | 1.1 | 15 |  |
| t06-cap-entry-length | platform | 1 | passed | 3/3 | 0.33 | 2.0 | 21 |  |
| t07-entry-counter | platform | 1 | passed | 4/4 | 0.43 | 2.0 | 28 |  |
| t08-ticket-keys | platform | 1 | passed | 4/4 | 0.27 | 1.2 | 15 |  |
| t09-tag-normalizer | platform | 1 | failed | 3/4 | 0.30 | 1.2 | 18 | write |
| t10-hours-by-project | platform | 1 | passed | 2/2 | 0.37 | 1.5 | 22 |  |
| t11-billable-amount | platform | 1 | passed | 2/2 | 0.45 | 2.3 | 30 |  |
| t13-csv-export | platform | 1 | passed | 2/2 | 0.44 | 1.7 | 27 |  |
| t14-rounded-time | platform | 1 | passed | 1/1 | 0.53 | 2.6 | 33 |  |
