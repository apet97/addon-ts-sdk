# Does each project of run 3 pass its own `npm run verify`?

Yes. All 66 projects pass every hidden test and their own check (100 %, 95 % interval for runs: 94 % to 100 %). The goal was 90 %. The runner started the check in each finished project, after the hidden tests. None had to be measured again.

`npm run verify` runs six steps in this order and stops at the first one that fails: type check, spec check, tests, lint, format check, planted bugs.

## Did the agent run it?

All 66 agents ran `npm run verify` themselves. For 36 of them the first try passed. For the other 30 it failed, and the agent repaired the project:

| Where the first try stopped | Projects |
| --------------------------- | -------- |
| Type check                  | 12       |
| Spec check                  | 11       |
| Lint                        | 3        |
| Tests                       | 2        |
| Not visible in the log      | 2        |

16 agents ran it once, 15 twice, and the others three to ten times. This comes from the session log of each agent: a command with `run verify`. `verify:fast` does not count.

No agent loosened the check to pass it: the scripts of the check and the settings of the lint, the format and the type check are the kit's own in all 66 projects. (`t10` 2 and `t18` 2 started from one of the kit's examples and have its settings.) One project switches a lint rule off in one line: `t26` 1 has a parameter of the type `any`.

## The last step: do the project's tests notice a planted bug?

The step puts small bugs into the add-on, one after another, and looks whether the project's own tests fail. A missed bug is only a warning in `npm run verify`. `npm run ready` fails for it.

|                                      | Run 2 | Run 3 |
| ------------------------------------ | ----- | ----- |
| Projects that reach this step        | 44    | 66    |
| Bugs planted                         | 304   | 530   |
| Noticed by the project's tests       | 105   | 273   |
| Missed                               | 178   | 214   |
| Changed nothing that anybody can see | 21    | 43    |
| Without a turn in the 60 seconds     | 112   | 5     |

39 of the 66 projects miss at least one bug, 18 notice each one that can be seen, and 9 have no place for such a bug. In 9 projects the step planted seven or more bugs and the tests noticed none: `t14` 1, `t17` 1, `t17` 2, `t22` 1, `t22` 2, `t26` 2, `t28` 1, `t32` 1, `t32` 2. (A number after a task is the run.)

All nine have only one test for each route. What the tests of all projects miss most often is a period in UTC instead of the right time zone. After that come the end of a long list, a running timer, the entries of another person, and an entry that starts exactly at the edge of the period.

Noticed and missed bugs of each project. The rest changed nothing that anybody can see:

| Task                      | Run 1              | Run 2              |
| ------------------------- | ------------------ | ------------------ |
| t01-long-entry-flag       | 0 of 2, 1 missed   | 0 of 1             |
| t02-default-description   | no place for a bug | no place for a bug |
| t03-project-task-template | 0 of 1             | no place for a bug |
| t04-client-tag            | 0 of 1             | 0 of 1, 1 missed   |
| t05-billable-hashtags     | no place for a bug | no place for a bug |
| t06-cap-entry-length      | 1 of 2, 1 missed   | 0 of 1             |
| t07-entry-counter         | 1 of 1             | 1 of 1             |
| t08-ticket-keys           | no place for a bug | no place for a bug |
| t09-tag-normalizer        | 0 of 1             | 0 of 1             |
| t10-hours-by-project      | 11 of 16, 5 missed | 15 of 15           |
| t11-billable-amount       | 11 of 12, 1 missed | 12 of 12           |
| t12-my-day-local          | 11 of 14, 2 missed | 12 of 14, 2 missed |
| t13-csv-export            | 12 of 15, 2 missed | 5 of 14, 8 missed  |
| t14-rounded-time          | 0 of 14, 13 missed | 9 of 15, 6 missed  |
| t15-profit                | 11 of 15, 3 missed | 13 of 14, 1 missed |
| t16-utilization           | 12 of 18, 6 missed | 10 of 16, 6 missed |
| t17-week-total            | 0 of 14, 14 missed | 0 of 14, 14 missed |
| t18-client-hours          | 7 of 14, 5 missed  | 11 of 14, 2 missed |
| t19-budget-burn           | 2 of 2             | 1 of 1             |
| t20-admin-archive-tag     | 1 of 1             | 0 of 1             |
| t21-notes-uninstall       | no place for a bug | no place for a bug |
| t22-daily-target          | 0 of 11, 11 missed | 0 of 12, 12 missed |
| t23-overtime-job          | 11 of 13, 1 missed | 10 of 16, 3 missed |
| t24-fill-descriptions     | 7 of 10, 3 missed  | 8 of 10, 2 missed  |
| t25-entry-count           | 3 of 11, 8 missed  | 7 of 10, 3 missed  |
| t26-overlap-finder        | 8 of 17, 7 missed  | 0 of 17, 10 missed |
| t27-holiday-flag          | 0 of 1, 1 missed   | 0 of 3, 1 missed   |
| t28-billable-sweep        | 0 of 13, 9 missed  | 9 of 11, 1 missed  |
| t29-invoice-preview       | 16 of 23, 6 missed | 6 of 15, 7 missed  |
| t30-standard-tags         | 0 of 1             | 1 of 1             |
| t31-payroll-week          | 11 of 14, 3 missed | 5 of 7             |
| t32-under-hours           | 0 of 15, 15 missed | 0 of 17, 16 missed |
| t33-team-hours-board      | 2 of 2             | 0 of 2, 2 missed   |
