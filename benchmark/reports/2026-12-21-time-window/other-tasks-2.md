# Agent benchmark results 2026-12-21T16-37-34-247Z

Agent: `claude -p {prompt} --model claude-sonnet-5-5 --effort medium --permission-mode bypassPermissions --output-format json --max-turns {maxTurns}`. Time cap 30 min, turn cap 80. Isolation: sandbox-exec per run (only its own folder, temp and toolkit readable; add-on offline while graded).
Toolkit built from: addon-ts-sdk a7e07ec, clockify-ts-sdk d25d6c9e.
Tasks (13): t15-profit, t16-utilization, t18-client-hours, t19-budget-burn, t20-admin-archive-tag, t21-notes-uninstall, t24-fill-descriptions, t25-entry-count, t26-overlap-finder, t27-holiday-flag, t28-billable-sweep, t29-invoice-preview, t30-standard-tags.
Conditions: platform. Repeats per task and condition: 1.

## Baselines

| Condition | Passing runs | Pass rate (runs) | Wilson 95% (runs) | Task mean pass rate | Task bootstrap 95% | Tasks always / never passed | Tasks that flipped | Hidden tests passed | Outages | Harness errors | Timeouts | Cost (USD) | Cost per pass | Median minutes | Median minutes (passes) | Output tokens |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| platform | 13/13 | 100% | 77%–100% | 100% | 100%–100% | 13 / 0 of 13 | 0 | 41/41 | 0 | 0 | 0 | 7.04 | 0.54 | 2.2 | 2.2 | 150583 |

Outages (service errors) and harness errors are excluded from pass rates and reported separately.
The task mean pass rate averages each task's pass fraction over its scored repeats; its 95% interval
is a percentile bootstrap over tasks (4000 resamples, fixed seed). The Wilson interval treats every
run as independent, which understates the spread when tasks repeat.

## Defects caught (failing hidden tests by category)

| Category | platform |
| --- | --- |

## Runs

| Task | Condition | Repeat | Status | Hidden tests | Cost (USD) | Minutes | Turns | Failing categories |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| t15-profit | platform | 1 | passed | 2/2 | 0.58 | 3.2 | 42 |  |
| t16-utilization | platform | 1 | passed | 1/1 | 0.58 | 3.0 | 40 |  |
| t18-client-hours | platform | 1 | passed | 1/1 | 0.71 | 4.2 | 48 |  |
| t19-budget-burn | platform | 1 | passed | 3/3 | 0.34 | 1.3 | 16 |  |
| t20-admin-archive-tag | platform | 1 | passed | 4/4 | 0.47 | 2.1 | 28 |  |
| t21-notes-uninstall | platform | 1 | passed | 3/3 | 0.44 | 2.0 | 28 |  |
| t24-fill-descriptions | platform | 1 | passed | 1/1 | 0.62 | 2.9 | 37 |  |
| t25-entry-count | platform | 1 | passed | 2/2 | 0.43 | 1.9 | 24 |  |
| t26-overlap-finder | platform | 1 | passed | 5/5 | 0.43 | 2.0 | 23 |  |
| t27-holiday-flag | platform | 1 | passed | 6/6 | 0.42 | 1.7 | 25 |  |
| t28-billable-sweep | platform | 1 | passed | 5/5 | 0.86 | 3.7 | 48 |  |
| t29-invoice-preview | platform | 1 | passed | 4/4 | 0.70 | 5.1 | 44 |  |
| t30-standard-tags | platform | 1 | passed | 4/4 | 0.47 | 2.2 | 25 |  |
