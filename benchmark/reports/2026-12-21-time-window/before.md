# Agent benchmark results 2026-12-21T15-23-33-260Z

Agent: `claude -p {prompt} --model claude-sonnet-5-5 --effort medium --permission-mode bypassPermissions --output-format json --max-turns {maxTurns}`. Time cap 30 min, turn cap 80. Isolation: sandbox-exec per run (only its own folder, temp and toolkit readable; add-on offline while graded).
Toolkit built from: addon-ts-sdk 8f01f9f, clockify-ts-sdk b92f6127.
Tasks (6): t31-payroll-week, t32-under-hours, t12-my-day-local, t17-week-total, t22-daily-target, t23-overtime-job.
Conditions: platform. Repeats per task and condition: 3.

## Baselines

| Condition | Passing runs | Pass rate (runs) | Wilson 95% (runs) | Task mean pass rate | Task bootstrap 95% | Tasks always / never passed | Tasks that flipped | Hidden tests passed | Outages | Harness errors | Timeouts | Cost (USD) | Cost per pass | Median minutes | Median minutes (passes) | Output tokens |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| platform | 16/18 | 89% | 67%–97% | 89% | 67%–100% | 5 / 0 of 6 | 1 | 46/51 | 0 | 0 | 0 | 7.08 | 0.44 | 1.6 | 1.6 | 143604 |

Outages (service errors) and harness errors are excluded from pass rates and reported separately.
The task mean pass rate averages each task's pass fraction over its scored repeats; its 95% interval
is a percentile bootstrap over tasks (4000 resamples, fixed seed). The Wilson interval treats every
run as independent, which understates the spread when tasks repeat.

## Pass fraction per task

| Task | platform |
| --- | --- |
| t31-payroll-week | 3/3 |
| t32-under-hours | 1/3 |
| t12-my-day-local | 3/3 |
| t17-week-total | 3/3 |
| t22-daily-target | 3/3 |
| t23-overtime-job | 3/3 |

## Defects caught (failing hidden tests by category)

| Category | platform |
| --- | --- |
| read | 2 |
| time | 3 |

## Run-to-run flips

Tasks whose outcome differed between repeats of the same condition:

| Task | Condition | Passed | Statuses by repeat |
| --- | --- | --- | --- |
| t32-under-hours | platform | 1/3 | passed, failed, failed |

## Runs

| Task | Condition | Repeat | Status | Hidden tests | Cost (USD) | Minutes | Turns | Failing categories |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| t31-payroll-week | platform | 1 | passed | 4/4 | 0.46 | 1.9 | 27 |  |
| t32-under-hours | platform | 1 | passed | 4/4 | 0.36 | 1.4 | 19 |  |
| t12-my-day-local | platform | 1 | passed | 2/2 | 0.31 | 1.3 | 20 |  |
| t17-week-total | platform | 1 | passed | 2/2 | 0.32 | 1.6 | 20 |  |
| t22-daily-target | platform | 1 | passed | 2/2 | 0.32 | 1.4 | 19 |  |
| t23-overtime-job | platform | 1 | passed | 3/3 | 0.59 | 2.5 | 36 |  |
| t31-payroll-week | platform | 2 | passed | 4/4 | 0.43 | 2.0 | 28 |  |
| t32-under-hours | platform | 2 | failed | 1/4 | 0.52 | 2.1 | 33 | time, read |
| t12-my-day-local | platform | 2 | passed | 2/2 | 0.34 | 1.9 | 21 |  |
| t17-week-total | platform | 2 | passed | 2/2 | 0.29 | 1.5 | 18 |  |
| t22-daily-target | platform | 2 | passed | 2/2 | 0.29 | 1.2 | 18 |  |
| t23-overtime-job | platform | 2 | passed | 3/3 | 0.56 | 2.3 | 34 |  |
| t31-payroll-week | platform | 3 | passed | 4/4 | 0.34 | 1.3 | 18 |  |
| t32-under-hours | platform | 3 | failed | 2/4 | 0.39 | 1.3 | 22 | time, read |
| t12-my-day-local | platform | 3 | passed | 2/2 | 0.31 | 1.2 | 20 |  |
| t17-week-total | platform | 3 | passed | 2/2 | 0.29 | 2.8 | 17 |  |
| t22-daily-target | platform | 3 | passed | 2/2 | 0.34 | 1.6 | 17 |  |
| t23-overtime-job | platform | 3 | passed | 3/3 | 0.63 | 2.9 | 35 |  |
