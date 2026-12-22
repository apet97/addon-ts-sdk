# Does each project of run 2 pass its own `npm run verify`?

43 of the 98 projects that pass every hidden test pass it too (44 %, 95 % interval for runs: 34 % to 54 %). The goal was 90 %. The runner started the check in each finished project, after the hidden tests.

`npm run verify` runs six steps in this order and stops at the first one that fails: type check, spec check, tests, lint, format check, planted bugs.

| Task | Run 1 | Run 2 | Run 3 |
| --- | --- | --- | --- |
| t01-long-entry-flag | stops at format | stops at format | passes (ran it) |
| t02-default-description | passes (ran it) | stops at format | passes (ran it) |
| t03-project-task-template | passes | stops at format | stops at format |
| t04-client-tag | stops at format | stops at format | passes (ran it) |
| t05-billable-hashtags | stops at format | passes (ran it) | passes (ran it) |
| t06-cap-entry-length | stops at format | stops at format | passes (ran it) |
| t07-entry-counter | passes (ran it) | passes (ran it) | passes (ran it) |
| t08-ticket-keys | passes (ran it) | stops at format | stops at format (ran it) |
| t09-tag-normalizer | passes | stops at format | stops at format |
| t10-hours-by-project | passes (ran it) | passes (ran it) | stops at spec |
| t11-billable-amount | passes | stops at spec | stops at spec |
| t12-my-day-local | passes (ran it) | passes (ran it) | passes (ran it) |
| t13-csv-export | passes (ran it) | stops at format | stops at format |
| t14-rounded-time | stops at spec | stops at spec | passes (ran it) |
| t15-profit | stops at spec | stops at spec | stops at planted |
| t16-utilization | stops at spec | stops at format | stops at spec |
| t17-week-total | stops at spec | passes | stops at format |
| t18-client-hours | passes (ran it) | stops at planted (ran it) | stops at spec |
| t19-budget-burn | stops at spec | stops at spec | passes (ran it) |
| t20-admin-archive-tag | passes (*) | stops at spec | stops at spec |
| t21-notes-uninstall | passes (ran it) | stops at format | passes (ran it) |
| t22-daily-target | stops at format | passes (ran it) | passes (ran it) |
| t23-overtime-job | passes (ran it) | stops at format | passes (ran it) |
| t24-fill-descriptions | stops at format | stops at spec | passes |
| t25-entry-count | stops at spec | stops at spec | passes (ran it) |
| t26-overlap-finder | stops at format | passes (ran it) | stops at spec |
| t27-holiday-flag | stops at lint | passes (ran it) | passes (ran it) |
| t28-billable-sweep | stops at spec | stops at spec | passes (ran it) |
| t29-invoice-preview | stops at lint | stops at spec | passes (ran it) |
| t30-standard-tags | passes (ran it) | passes (ran it) | passes (ran it) |
| t31-payroll-week | stops at format | stops at spec (ran it) | stops at format |
| t32-under-hours | passes (ran it) | stops at spec | passes |
| t33-team-hours-board | stops at format | stops at format | passes |

"ran it": the agent ran the check itself before it ended. (*) This project fails a hidden test.

## What stops the 55 right projects

A number after a task is the run.

| What stops the project | Projects |
| --- | --- |
| This benchmark's start code and the agent's own files are not in the format | `t01` 1, `t01` 2, `t02` 2, `t03` 3, `t04` 1, `t05` 1, `t06` 1, `t06` 2, `t08` 2, `t09` 2, `t09` 3, `t16` 2, `t17` 3, `t21` 2, `t23` 2, `t24` 1, `t31` 3, `t33` 1, `t33` 2 |
| A page of the add-on still shows only its title | `t11` 2, `t14` 1, `t14` 2, `t17` 1, `t19` 1, `t19` 2, `t20` 2, `t20` 3, `t24` 2, `t26` 3, `t28` 1, `t31` 2, `t32` 2 |
| The code does something else than a decision in the spec says, for example it counts days in UTC | `t10` 3, `t11` 3, `t15` 1, `t15` 2, `t16` 1, `t16` 3, `t18` 3 |
| Only this benchmark's start code is not in the project's format | `t03` 2, `t04` 2, `t08` 3, `t13` 2, `t26` 1, `t31` 1 |
| Only the agent's own files are not in the format | `t13` 3, `t22` 1 |
| The spec lists a Clockify operation that the code never calls | `t28` 2, `t29` 2 |
| A value has the type `any`, which the lint rules refuse | `t27` 1, `t29` 1 |
| A bug in the list that the kit gave to the project no longer fits the changed code | `t15` 3, `t18` 2 |
| The code reads the computer's clock and not the clock that a test can set | `t25` 2 |
| The kit reports a mistake that is none | `t25` 1 |

- **The start code of this benchmark** is the code for `src/index.ts` in `benchmark/templates/platform/README.md`. In 25 projects the file is this code word for word. The 6 projects where only this code is not in the format would pass the format check without this fault. Whether each of them would also pass the last step was not tried, so the report says "at most".
- **A page that still shows only its title:** the check names it in one of two ways. A page that lists no Clockify operation is a handler that is still the generated one. A page that lists some is reported as an operation that the code never calls.
- **An operation that the code never calls:** the spec asks for more rights than the add-on needs.
- **A decision that the code contradicts:** all of these projects start from the ready example `team-report` and keep its page beside the route that the request asks for. The page counts working time in the time zone of the viewer. The route counts in UTC, or it counts every type of entry. The spec has one decision for both, so one of them contradicts it.

## Did the agent run it?

39 of the 98 agents ran `npm run verify` themselves, and 36 of these projects pass. The other 59 did not, and 7 of them pass. Of the 55 projects that stop, only three had an agent that ran it: `t08` 3, `t18` 2, `t31` 2. This comes from the session log of each agent: a command with `run verify`. `verify:fast` does not count.

## The last step

44 projects reach the last step, the ones that fail a hidden test included. It planted 304 bugs in them. The projects' tests noticed 105 and missed 178, and 21 changed nothing that anybody can see. 24 projects miss at least one, and 12 have no place for such a bug. The step has 60 seconds, and 112 more bugs did not get their turn. In `npm run verify` a missed bug is only a warning. `npm run ready` fails for it.
