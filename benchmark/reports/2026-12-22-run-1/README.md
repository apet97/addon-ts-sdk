# All 32 tasks with the kit, run 1 (2026-12-22)

**Result.** In 94 of 96 runs (32 tasks, three runs each), the add-on that an agent built with the kit passes every hidden test. Without `t30-standard-tags`, which a rule written before the run leaves out of the sums, it is 92 of 93. 89 of the 94 projects also pass the check that the kit gives them, `npm run verify`. One of the two failures is a fault of the grader. The other one is real: the add-on did its set-up work inside the settings event and answered 500 while Clockify limited its requests.

A pass is not a proof that the add-on is right. The hidden tests of four tasks (`t12`, `t26`, `t28`, `t29`) let an add-on pass that counts days in UTC with a token of the real Clockify. [What the numbers do not show](#what-the-numbers-do-not-show) has the details.

## The question

How often does an agent that knows only the kit turn a short request into an add-on that passes tests it never saw? And does the finished project pass its own `npm run verify`, so that a person who gets it can trust that check?

## What was measured

- Condition `platform` only: the agent gets the kit and the offline Clockify. The conditions without the kit belong to run 2.
- Built from addon-ts-sdk `b33f65cd` and clockify-ts-sdk `914a33c8`.
- Agent: `claude -p` with `claude-sonnet-5-5`, effort medium, at most 30 minutes and 80 turns. All 32 tasks, three repeats.
- The runner did not record whether a project passes its own `verify`. So each run was repeated from its transcript afterwards: the same commands and edits in the same order on the same commits, without a model, then the hidden tests, then `npm run verify` in the finished project. All 294 hidden tests gave the same result as the first time.

## Numbers

| Measure | Result |
| --- | --- |
| Runs that pass every hidden test | 94 of 96 (95 % interval for tasks: 95 % to 100 %) |
| Tasks that pass in all three runs | 30 of 32; no task fails in all three |
| Hidden tests passed | 290 of 294 |
| Projects that pass every hidden test and their own `npm run verify` | 89 of 94 (95 % interval for runs: 88 % to 98 %) |
| Runs without a result (service errors, faults of the runner, time limit) | 0 |
| Cost, total and for each passing run (USD) | 40.26 and 0.43 |
| Minutes for one run, median and longest | 2.7 and 14.8 |
| Agent turns for one run, mean and median | 23.1 and 21 |

## The two failures

- **`t19-budget-burn`, run 3: a fault of the grader.** The add-on reads a detailed report. The grader's time entries lack fields that Clockify always returns (the type, the lock state, the custom fields, the cost rate), so the offline Clockify could not make the report and answered 501. With complete entries the same add-on shows the expected 950.00. The two other runs of the task read the entries one by one and pass. The count stays 94 of 96: a run that the grader could not judge is not a pass.
- **`t30-standard-tags`, run 3: a fault of the add-on.** The task says: "When the add-on is installed, make sure the workspace has these tags". This agent did the whole work inside the settings event. It wrote a loop that should repeat a refused request, but the loop never repeated one: it read `error.status`, and the error has its code in `statusCode`. While Clockify limited the rate, the event answered 500. The project passed its own `verify`. So the kit's check did not see it. (Corrected on 2026-12-22: the first text did not say that the loop never worked. No result changes.)

`t30-standard-tags` has a second problem, found on the same day in the real Clockify: Clockify refuses the token of a new installation until the add-on has answered the installation event. The hidden test allowed calls that the real Clockify refuses. A rule written before the run says that this task counts in neither sum. Without it, 92 of 93 runs pass and 280 of 282 hidden tests.

## What the numbers show

- **With the kit, an agent passes the hidden tests in nearly every run**, in under three minutes in the median case and for less than half a dollar on average.
- **A project that passes the hidden tests nearly always passes the kit's own check too.** The five others stop at a style check: four at lint and one at the format check. Their types, their spec and their tests are right. Three of the five stop at one lint rule, which is not in the generated projects any more.
- **The kit's own check does not find each wrong add-on.** The add-on of `t30-standard-tags`, run 3, passes its own `verify`.

## What the numbers do not show

- **Nothing about the kit's share.** There is no run without the kit on these commits. The run before is from 2026-12-20 and older code: 23 of 30 with the kit, 5 of 30 without it, 27 of 30 with the offline Clockify alone.
- **Four tasks favoured the kit.** In `t12`, `t26`, `t28` and `t29` the hidden tests named the viewer's time zone only in a claim of the token. Clockify never signs such a claim (none of its recorded tokens has one), and the kit read the claim first. All twelve runs of these tasks passed. With the token of the real Clockify such an add-on counts the days in UTC. In three of the four tasks, an add-on that rightly read the zone from the person's profile would have failed. Run 2 names the zone as Clockify does.
- **Hidden tests cover what they were written for.** On the same day, twelve agents built add-ons from new requests, and a second agent tried to break each one. Every one of them had passed `verify` in a version that the second agent found wrong. The hidden tests of this benchmark do not look for most of these faults.
- **A repeated run is not the agent.** It shows the project that the agent left, not what the agent would do with other check results.

## What changed after this run

- The grader's entries have every field that Clockify returns, and a test compares them with a recorded entry.
- The runner itself runs `verify` in each finished project. It keeps the source and the log, and it names each request that the offline Clockify could not answer.
- The installation of an add-on starts a job, which waits until the token works.
- The lint rule `no-unnecessary-condition` is not in the generated projects any more. During the runs it reported 95 places in 38 of the 96 projects, and none of them was a fault: 84 were guards for a value that cannot be missing according to its type, and 11 were other harmless conditions. For 90 fields the type itself was wrong: the SDK said that they are never null, and Clockify sends null.
- The tokens of the grader have no time zone claim, and the request of `t12` says "the time zone of their profile".

Open: `verify` has to notice an add-on that works inside an event and answers 500, as in `t30-standard-tags`, run 3.

Run 2 uses the kit with these changes and adds the two conditions without it. Its hidden tests and the text that each agent gets differ from run 1, so the two tables are not one series. Four tasks (`t11`, `t15`, `t19`, `t29`) are slightly easier in run 2, because the grader's entries carry the amounts that Clockify returns.

## Files

- `results.md`: the runner's table for all 96 runs.
- `own-verify.md`: how `npm run verify` ended in each project, and how the repetition was checked.
