# All 33 tasks with the kit, run 3 (2026-12-22)

**Result.** All 66 projects are right, and all 66 pass the check that the kit gives them, `npm run verify` (100 %). The goal was 90 %, so this run reaches it. In run 2 it was 43 of 98 (44 %). A project is called right here when it passes every hidden test of its task.

- All 66 agents ran `npm run verify` themselves. In run 2 it was 39 of 98. For 30 of the 66 the first try failed, and each of these agents repaired its project.
- The weak point is the projects' own tests. Of 530 bugs that the check planted, they missed 214 (40 %). In `npm run verify` that is only a warning.
- The benchmark and the check changed since run 2, see [What changed since run 2](#what-changed-since-run-2). So the difference between the two runs is not the effect of the kit alone.
- The 66 runs are 33 tasks twice, not 66 independent tasks.

## The question

In run 2, nearly every add-on was right, but most projects did not pass their own check. The kit and one text of the benchmark were repaired after that. Does an agent now deliver a project that is right and also passes its own check?

## The rule

It was written before run 2 had ended and before this run began: **at least 90 % of the right projects pass their own `npm run verify`.** If all 66 projects are right, 60 must pass.

- The runner starts the check in each finished project, after the hidden tests.
- Only a check that ran into the time limit of 10 minutes is measured again, from the kept source on a quiet computer. That happened to no project.

## What was measured

- 33 tasks, `platform` twice each (66 runs). The runs without the kit were not repeated, so this run does not measure what the kit adds. Run 2 does.
- Agent: `claude -p` with `claude-sonnet-5-5`, effort medium, at most 30 minutes and 80 turns, Claude Code 2.1.355, Node 26.13.0. All of this is as in run 2.
- Kit: addon-ts-sdk `f4547b93`, clockify-ts-sdk `a0a89c35`. Run 2 had `e818b4fe` and `ff9a97d8`.
- The runs started before the full CI of this kit commit had ended. The commit before it had 17 of 19 jobs green, and the two red ones had the same single test: a rule about refused messages also counted the messages of a second workspace. This commit repairs it. The full CI of `f4547b93` ended with all 19 jobs green.
- Four runs at a time on one Mac. No other heavy work ran on it during the runs.

## Numbers

| Measure                                               | Run 2                   | Run 3                    |
| ----------------------------------------------------- | ----------------------- | ------------------------ |
| Runs that pass every hidden test                      | 98 of 99 (99 %)         | 66 of 66 (100 %)         |
| 95 % interval for runs                                | 94 % to 100 %           | 94 % to 100 %            |
| The same without `t09` and `t16`, whose tests changed | 92 of 93                | 62 of 62                 |
| Hidden tests passed                                   | 317 of 318              | 212 of 212               |
| Right projects that pass their own `npm run verify`   | 43 of 98 (44 %)         | 66 of 66 (100 %)         |
| 95 % interval for runs                                | 34 % to 54 %            | 94 % to 100 %            |
| Own check, without `t09` and `t16`                    | 42 of 92 (46 %)         | 62 of 62 (100 %)         |
| The same with the repaired start code                 | at most 49 of 98 (50 %) | the same number as above |
| Right projects whose agent ran `npm run verify`       | 39 of 98 (40 %)         | 66 of 66 (100 %)         |
| Planted bugs that the projects' tests missed          | 178 of 304 (59 %)       | 214 of 530 (40 %)        |
| Cost, total and for each passing run (USD)            | 44.60 and 0.46          | 30.80 and 0.47           |
| Minutes for one run, median and longest               | 2.9 and 15.4            | 2.9 and 8.0              |
| Runs without a result                                 | 0                       | 0                        |

The intervals treat each run as independent, so they are too narrow. Counted by tasks, both projects pass in 33 of 33 tasks. The interval for that is 90 % to 100 %.

## What changed since run 2

**In the benchmark.** Requests, contract, grader and runner are the same. Three files are not. The totals above count every task, but no comparison of single tasks between run 2 and run 3 includes `t09` or `t16`:

- **`t09-tag-normalizer` has a corrected hidden test** (`db4e6e32` and `5eeb939e`). The request is the same. The test changed in two places, because recordings show what Clockify does with spaces in a tag name:
  - **The name that it creates.** The old test made a name with two ordinary spaces in a row and expected the add-on to see both. Clockify stores them as one. The new name has a no-break space, so it keeps two.
  - **One expected result.** The test archives a duplicate and looks at its name afterwards. It expected `Client  Work` with two spaces and now expects `Client Work` with one, because Clockify takes one of the two away when an add-on sends the name together with `archived`. With the offline Clockify of this run, no right add-on could reach the old result.
- **`t16-utilization` is graded more strictly** (`38361bf3`). The request asks for active users. The old hidden test had only active people, so it also passed an add-on that lists a member whom an admin deactivated. The new test has such a member, who must not be in the list.
- **The start code that each agent gets has the right format** (`f5f523b8`). In run 2, three of its lines were not in the format that the project's own check asks for. 25 right projects stopped there, 6 of them for this reason alone. This was a fault of the benchmark, and its repair alone would have brought run 2 to at most 50 %.

**In the offline Clockify.** The hidden tests run against the emulator of clockify-ts-sdk, and this run has a newer one (`a0a89c35` after `ff9a97d8`). It answers more like the recordings of the real Clockify. Besides the spaces in a tag name, these changes concern what the tasks use: the plan of a workspace decides more answers, a list of holidays is in Clockify's order and in days of the caller's time zone, and a request that no recording covers gets a 501 which says what is missing.

**In the SDK that an add-on calls.** `entryListBounds` and the other functions for a period refuse a bound that is only a date or has no time zone, and the functions for a person's day refuse a missing time zone. Before, both read the time zone of the computer. So an add-on with this mistake now stops with an error, where it could show wrong hours before.

**In the check.** `npm run verify` is stricter in these points, so a project that passed in run 2 could stop today:

- **A page that shows only its title fails**, also when a view belongs to it. In run 2 the check let such a page pass: 29 of the 99 projects had one, and 11 of them passed the check. The message says that a view and an action work without a page, and names both ways out.
- **A write of a job or a webhook that Clockify applies again each time that it comes fails** when nothing keeps it from being sent twice (`E_BARE_WRITE`).
- **An expense whose amount is a value times 100 fails**, because Clockify takes this amount in major units (`E_EXPENSE_UNITS`).
- **A read of running timers that misses the older ones fails** (`E_OLDER_TIMERS`). A read of a period gives only the timers that started in it. The finding does not come when the spec records that running timers do not count.
- **An add-on that sends to another service must also show an example of each answer that it reads, use the result of a message and give a message a fixed ID** (`E_OUTSIDE_ANSWERS`, `E_RESULT_UNREAD`, `E_MESSAGE_ID`). No task asks for another service.

It is more lenient where it was wrong in run 2:

- `E_FIRST_PAGE` knows both ways to write the request of a report.
- An entry in the list of planted bugs can stand for every place of its text, and a message says what to do with an entry that no longer fits.
- The generated test of an add-on without a job no longer reads the table of jobs, and the last step no longer crashes on a Mac.

**In what the kit tells an agent:**

- The main page and the recipes are shorter than what an agent's shell shows at once.
- The generator, a type check and the tests end with the sentence that the add-on is done only when `npm run verify` passes.
- The recipes show a view without a page. In run 2, each of the three recipes with a view had put it into a page that nobody wrote.

## What the numbers do not show

- **Not one series with run 2.** The kit, the check, the offline Clockify, two hidden tests and the start code changed together. The two runs show where the kit stands, not which change did it.
- **Nothing about tasks that nobody has seen.** The kit was repaired with the failures of run 2 in view, and this run uses the same 33 tasks. So it shows that these faults are gone, not how the kit does on new tasks.
- **Nothing about the runs without the kit.** They were not repeated with the new tests of `t09` and `t16`.
- **Two runs for each task.** They say little about one task. The intervals show how wide the uncertainty is.
- **A project can pass its own check with weak tests.** 39 of the 66 projects miss at least one planted bug. [own-verify.md](own-verify.md) shows each project and what the tests miss most often.
- **Hidden tests cover what they were written for.** An add-on that passes them can still be wrong.
- **Nothing about messages to other services.** No task asks for one, and no project uses `outside.answer`, the kit's helper for the answers of such a service.

## The kit after this run

The kit went on after `f4547b93`. The helpers and texts that came later, up to `63c58c15`, were not measured with agents.

But the later check was tried on the projects of this run: each one was generated again with `4bab8853`, and then its own `npm run verify` ran. All 66 pass. This counts for `63c58c15` too, because the only difference is two entries in a list that one test of the kit reads and no project uses.

## Files

- [`results-platform.md`](results-platform.md): the runner's table for the 66 runs.
- [`own-verify.md`](own-verify.md): how `npm run verify` ended, how often it stopped an agent first, and how many planted bugs each project notices.
