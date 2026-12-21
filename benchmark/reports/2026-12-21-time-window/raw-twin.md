# Agent benchmark results 2026-12-21T16-00-51-676Z

Agent: `claude -p {prompt} --model claude-sonnet-5-5 --effort medium --permission-mode bypassPermissions --output-format json --max-turns {maxTurns}`. Time cap 30 min, turn cap 80. Isolation: sandbox-exec per run (only its own folder, temp and toolkit readable; add-on offline while graded).
Toolkit built from: addon-ts-sdk 0b4710b, clockify-ts-sdk 0b85d3e8.
Tasks (2): t31-payroll-week, t32-under-hours.
Conditions: raw-twin. Repeats per task and condition: 3.

## Baselines

| Condition | Passing runs | Pass rate (runs) | Wilson 95% (runs) | Task mean pass rate | Task bootstrap 95% | Tasks always / never passed | Tasks that flipped | Hidden tests passed | Outages | Harness errors | Timeouts | Cost (USD) | Cost per pass | Median minutes | Median minutes (passes) | Output tokens |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| raw-twin | 2/6 | 33% | 10%–70% | 33% | 0%–67% | 0 / 1 of 2 | 1 | 12/24 | 0 | 0 | 0 | 2.67 | 1.33 | 1.8 | 1.5 | 76042 |

Outages (service errors) and harness errors are excluded from pass rates and reported separately.
The task mean pass rate averages each task's pass fraction over its scored repeats; its 95% interval
is a percentile bootstrap over tasks (4000 resamples, fixed seed). The Wilson interval treats every
run as independent, which understates the spread when tasks repeat.

## Pass fraction per task

| Task | raw-twin |
| --- | --- |
| t31-payroll-week | 2/3 |
| t32-under-hours | 0/3 |

## Defects caught (failing hidden tests by category)

| Category | raw-twin |
| --- | --- |
| read | 3 |
| time | 9 |

## Run-to-run flips

Tasks whose outcome differed between repeats of the same condition:

| Task | Condition | Passed | Statuses by repeat |
| --- | --- | --- | --- |
| t31-payroll-week | raw-twin | 2/3 | failed, passed, passed |

## Runs

| Task | Condition | Repeat | Status | Hidden tests | Cost (USD) | Minutes | Turns | Failing categories |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| t31-payroll-week | raw-twin | 1 | failed | 1/4 | 0.49 | 1.9 | 24 | time |
| t32-under-hours | raw-twin | 1 | failed | 1/4 | 0.52 | 3.2 | 30 | time, read |
| t31-payroll-week | raw-twin | 2 | passed | 4/4 | 0.33 | 1.3 | 15 |  |
| t32-under-hours | raw-twin | 2 | failed | 1/4 | 0.40 | 1.4 | 19 | time, read |
| t31-payroll-week | raw-twin | 3 | passed | 4/4 | 0.45 | 1.6 | 23 |  |
| t32-under-hours | raw-twin | 3 | failed | 1/4 | 0.47 | 1.9 | 23 | time, read |
