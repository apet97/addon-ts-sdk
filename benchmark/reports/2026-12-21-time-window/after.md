# Agent benchmark results 2026-12-21T15-23-32-240Z

Agent: `claude -p {prompt} --model claude-sonnet-5-5 --effort medium --permission-mode bypassPermissions --output-format json --max-turns {maxTurns}`. Time cap 30 min, turn cap 80. Isolation: sandbox-exec per run (only its own folder, temp and toolkit readable; add-on offline while graded).
Toolkit built from: addon-ts-sdk 0b4710b, clockify-ts-sdk 0b85d3e8.
Tasks (6): t31-payroll-week, t32-under-hours, t12-my-day-local, t17-week-total, t22-daily-target, t23-overtime-job.
Conditions: platform. Repeats per task and condition: 3.

## Baselines

| Condition | Passing runs | Pass rate (runs) | Wilson 95% (runs) | Task mean pass rate | Task bootstrap 95% | Tasks always / never passed | Tasks that flipped | Hidden tests passed | Outages | Harness errors | Timeouts | Cost (USD) | Cost per pass | Median minutes | Median minutes (passes) | Output tokens |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| platform | 18/18 | 100% | 82%–100% | 100% | 100%–100% | 6 / 0 of 6 | 0 | 51/51 | 0 | 0 | 0 | 7.82 | 0.43 | 2.0 | 2.0 | 161020 |

Outages (service errors) and harness errors are excluded from pass rates and reported separately.
The task mean pass rate averages each task's pass fraction over its scored repeats; its 95% interval
is a percentile bootstrap over tasks (4000 resamples, fixed seed). The Wilson interval treats every
run as independent, which understates the spread when tasks repeat.

## Pass fraction per task

| Task | platform |
| --- | --- |
| t31-payroll-week | 3/3 |
| t32-under-hours | 3/3 |
| t12-my-day-local | 3/3 |
| t17-week-total | 3/3 |
| t22-daily-target | 3/3 |
| t23-overtime-job | 3/3 |

## Defects caught (failing hidden tests by category)

| Category | platform |
| --- | --- |

## Run-to-run flips

No task changed outcome between repeats.

## Runs

| Task | Condition | Repeat | Status | Hidden tests | Cost (USD) | Minutes | Turns | Failing categories |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| t31-payroll-week | platform | 1 | passed | 4/4 | 0.49 | 2.4 | 29 |  |
| t32-under-hours | platform | 1 | passed | 4/4 | 0.42 | 2.0 | 23 |  |
| t12-my-day-local | platform | 1 | passed | 2/2 | 0.63 | 2.9 | 43 |  |
| t17-week-total | platform | 1 | passed | 2/2 | 0.28 | 1.1 | 17 |  |
| t22-daily-target | platform | 1 | passed | 2/2 | 0.29 | 1.1 | 15 |  |
| t23-overtime-job | platform | 1 | passed | 3/3 | 0.77 | 6.4 | 48 |  |
| t31-payroll-week | platform | 2 | passed | 4/4 | 0.43 | 2.1 | 23 |  |
| t32-under-hours | platform | 2 | passed | 4/4 | 0.42 | 1.9 | 26 |  |
| t12-my-day-local | platform | 2 | passed | 2/2 | 0.39 | 2.4 | 27 |  |
| t17-week-total | platform | 2 | passed | 2/2 | 0.27 | 1.4 | 17 |  |
| t22-daily-target | platform | 2 | passed | 2/2 | 0.45 | 2.4 | 29 |  |
| t23-overtime-job | platform | 2 | passed | 3/3 | 0.63 | 3.8 | 37 |  |
| t31-payroll-week | platform | 3 | passed | 4/4 | 0.33 | 1.2 | 18 |  |
| t32-under-hours | platform | 3 | passed | 4/4 | 0.41 | 1.9 | 27 |  |
| t12-my-day-local | platform | 3 | passed | 2/2 | 0.30 | 1.1 | 19 |  |
| t17-week-total | platform | 3 | passed | 2/2 | 0.32 | 1.3 | 15 |  |
| t22-daily-target | platform | 3 | passed | 2/2 | 0.34 | 1.3 | 17 |  |
| t23-overtime-job | platform | 3 | passed | 3/3 | 0.65 | 4.6 | 41 |  |
