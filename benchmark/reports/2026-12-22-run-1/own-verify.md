# Does each project of run 1 pass its own `npm run verify`?

91 of the 96 projects pass, among them 89 of the 94 projects that pass every hidden test. The other five stop at a style check. In all 96 projects, the type check, `create-clockify-addon --check --strict` and the tests pass.

`npm run verify` runs five steps in this order and stops at the first one that fails: type check, spec check, tests, lint, format check.

| Task | Run 1 | Run 2 | Run 3 |
| --- | --- | --- | --- |
| t01-long-entry-flag | stops at lint | passes | passes |
| t02-default-description | passes | passes | passes |
| t03-project-task-template | passes | passes | passes |
| t04-client-tag | passes | passes | passes |
| t05-billable-hashtags | passes | passes | passes |
| t06-cap-entry-length | passes | passes | passes |
| t07-entry-counter | passes | passes | passes |
| t08-ticket-keys | passes | passes | passes |
| t09-tag-normalizer | passes | passes | passes |
| t10-hours-by-project | passes | passes | passes |
| t11-billable-amount | passes | passes | passes |
| t12-my-day-local | passes | passes | passes |
| t13-csv-export | stops at lint | passes | passes |
| t14-rounded-time | passes | passes | passes |
| t15-profit | passes | passes | stops at lint |
| t16-utilization | passes | passes | passes |
| t17-week-total | passes | passes | passes |
| t18-client-hours | passes | passes | passes |
| t19-budget-burn | passes | passes | passes (*) |
| t20-admin-archive-tag | passes | passes | passes |
| t21-notes-uninstall | passes | passes | passes |
| t22-daily-target | passes | passes | stops at format |
| t23-overtime-job | passes | passes | passes |
| t24-fill-descriptions | passes | passes | passes |
| t25-entry-count | passes | passes | passes |
| t26-overlap-finder | passes | passes | passes |
| t27-holiday-flag | passes | stops at lint | passes |
| t28-billable-sweep | passes | passes | passes |
| t29-invoice-preview | passes | passes | passes |
| t30-standard-tags | passes | passes | passes (*) |
| t31-payroll-week | passes | passes | passes |
| t32-under-hours | passes | passes | passes |

(*) This project fails a hidden test: see the [report](README.md).

## The five projects that stop

| Project | Step | What it says |
| --- | --- | --- |
| t01-long-entry-flag, run 1 | lint | `no-unnecessary-condition`, 1 place |
| t13-csv-export, run 1 | lint | `no-unnecessary-condition`, 4 places |
| t15-profit, run 3 | lint | `no-explicit-any`, 2 places |
| t27-holiday-flag, run 2 | lint | `no-unnecessary-condition`, 1 place |
| t22-daily-target, run 3 | format check | two files are not formatted: `src/index.ts`, `tests/routes.test.ts` |

The rule `no-unnecessary-condition` is not in the generated projects any more. Without it, three of the five projects get past the lint step. Whether they then pass the format check was not measured.

## How this was measured

The runner of run 1 did not run `verify` itself. So the commands and edits of each agent were taken from its transcript and repeated, without a model, in the same order, on the same commits and in the same sandbox. The hidden tests ran again on each project, and then `npm run verify`.

- All 294 hidden tests gave the same result as in run 1.
- In 34 of the 96 runs, 47 commands ended with another exit code than the transcript says. No effect on a project was found:
  - 23 end with a `grep` that finds nothing. The agent's tool does not count this as an error.
  - 10 print documents, with a separator line that the shell of the repetition refuses.
  - 7 were calls of a tool that does not exist (`bash` instead of `Bash`). The first time nothing ran, and the repetition ran them. Three of them write files, and the agent's next command writes the same content again.
  - 4 read an output file of the first session.
  - 2 were tests of `t30-standard-tags` that the repetition stopped after five minutes.
  - 1 ends a server.
- One `verify` took 24 seconds in the median case and 57 seconds at most, with two runs at a time on one 8-core computer.
