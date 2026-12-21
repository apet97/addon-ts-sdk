# Time-window benchmark, before and after (2026-12-21)

**Result.** With the kit of 2026-12-21, an agent built a correct add-on in 18 of 18 runs on six time
tasks. With the kit of the day before, it did so in 16 of 18 runs. The pass rates are too close to
tell apart with 3 repeats. The clear change is in the kit's own check. Before, `npm run verify:fast`
passed for 5 of 18 generated projects, and all 5 called `timeEntries.listForUser` directly; 2 of them
computed wrong hours. After, it passed for 18 of 18, all read entries through a helper, and none
computed wrong hours.

## The question

Clockify reads the `start` and `end` of the time-entry list as wall-clock time in the caller's time
zone. For an add-on the caller is the user who installed it. An add-on that sends a UTC week
therefore misses or adds hours at the edges of the week. Does the kit make an agent build an add-on
that is right when the installing user is outside UTC?

## What was compared

| Name | Agent gets | Built from |
| --- | --- | --- |
| Before | The kit (condition `platform`) | addon-ts-sdk `8f01f9f`, clockify-ts-sdk `b92f6127` |
| After | The kit (condition `platform`) | addon-ts-sdk `0b4710b`, clockify-ts-sdk `0b85d3e8` |
| Raw with twin | No kit, the offline twin (condition `raw-twin`) | the "after" commits |

"Before" was run with `BENCH_TOOLKIT_FROM`, so its agent got the older kit and both kits were graded
by the same hidden tests on the same twin. Agent: `claude -p` with `claude-sonnet-5-5`, effort
medium. Tasks: the two new ones, `t31-payroll-week` and `t32-under-hours`, where the installing user
is in Los Angeles, Auckland, Belgrade or New York, and four older time tasks (`t12`, `t17`, `t22`,
`t23`). 3 repeats each. Raw with twin ran on the two new tasks only.

## Numbers

| Measure | Before | After | Raw with twin |
| --- | --- | --- | --- |
| Runs that pass every hidden test, six tasks | 16 of 18 | 18 of 18 | not run |
| Runs that pass, `t31-payroll-week` | 3 of 3 | 3 of 3 | 2 of 3 |
| Runs that pass, `t32-under-hours` | 1 of 3 | 3 of 3 | 0 of 3 |
| Runs that pass, the four older tasks | 12 of 12 | 12 of 12 | not run |
| Failed hidden tests, category `time` | 3 | 0 | 9 |
| Failed hidden tests, category `read` | 2 | 0 | 3 |
| Projects that read entries only through a helper | 13 of 18 | 18 of 18 | not applicable |
| Projects whose own `verify:fast` passes | 5 of 18 | 18 of 18 | not applicable |
| Projects whose `verify:fast` passes and whose hours are wrong | 2 | 0 | not applicable |
| Projects whose own lint passes | 14 of 18 | 16 of 18 | not applicable |
| Projects whose own format check passes | 4 of 18 | 11 of 18 | not applicable |
| Cost, total and for each passing run (USD) | 7.08 and 0.44 | 7.82 and 0.43 | 2.67 and 1.33 |
| Median minutes for one run | 1.6 | 2.0 | 1.8 |
| Mean agent turns for one run | 23.4 | 26.2 | 22.3 |

The first six rows and the cost and time rows come from `before.md`, `after.md` and `raw-twin.md`,
which the benchmark runner wrote. The project rows come from `projects.md`: after the runs,
`analyse.mjs` read each kept project's source and ran its own `verify:fast` (type check and
`create-clockify-addon --check`), tests, lint and format check, each with the kit that built it.

## What the numbers show

- **Before, the kit's check rejected the right code and accepted the wrong code.** 13 of the 18
  "before" projects read entries only through `entriesStartingIn` or `timeEntriesIn`, as the skill
  text already told the agent. The check failed all 13: 11 with `E_OPERATION_UNUSED` and
  `E_SCOPE_UNUSED`, because it did not see the helper's call, and 2 with a type error. The 5 projects
  that passed the check all called `timeEntries.listForUser` directly. 2 of those 5 sent the week's
  own instants and computed wrong hours (both `t32-under-hours`, category `time`).
- **After, the check and the hidden tests agree.** All 18 projects use a helper, all 18 pass the
  check, and all 18 pass the hidden tests.
- **The new tasks catch the defect.** An agent without the kit, with the same twin, failed 4 of 6
  runs on the two new tasks, with 9 failed hidden tests in category `time`.

## What the numbers do not show

- **The pass rates do not differ beyond noise.** 16 of 18 against 18 of 18 is a difference of two
  runs, both on one task. The plan written before the run asked for at least 4 of 6 passing runs on
  the new tasks "after" against at most 2 of 6 "before". "Before" passed 4 of 6, so that rule is not
  met. Its premise was wrong: the older skill text already led most agents to a helper, although the
  check then rejected their code.
- **Time is not a clean measure here.** Both kits ran at the same time on one 8 GB machine, and
  other local work ran beside them. "After" took 0.4 minutes more for a run and 2.8 more turns. One
  cause that fits (not measured): the check now passes, so the agent runs more of it.
- **"Before" tested its own code on the older twin**, which read the window in the listed user's
  zone and refused another user's list outside UTC. Part of a "before" failure can come from that
  twin and not from the kit.
- **`t12-my-day-local` needed a harness fix first.** Its hidden test did not pass the viewer's
  `timezone` claim, so every add-on failed it (`0b4710b`). The numbers above are from runs after
  that fix. A first start of both runs, before the fix, is not counted.

## Regression check on the other 26 tasks

The six tasks above are time tasks. To see whether the new check or the twin's new rules made
other work harder, the final code (addon-ts-sdk `a7e07ec`, clockify-ts-sdk `d25d6c9e`) ran the other
26 tasks once, with the kit.

| Measure | Result |
| --- | --- |
| Runs that pass every hidden test | 24 of 26 |
| Failed: `t02-default-description` | The add-on stopped before it served `/manifest` (category `setup`). |
| Failed: `t09-tag-normalizer` | 3 of 4 hidden tests; a tag name kept a leading space (category `write`). |
| Agent reports that name `E_RAW_TIME_WINDOW` | 0 of 26 |
| Cost of the 26 counted runs (USD) | 11.66 |

The last full run before this work (2026-12-20, a kit two days older, an older twin) passed 19 of
the same 26 tasks, with `t02` among its failures. That run is not a pair for this one: the kit and
the twin both differ, and each task ran once. The rule written before the run was: fewer than 16
passing, or a failure that names the time-window check or a time window, means a regression.
Neither happened. So these runs give no sign that the time-window work made other tasks harder.
With the first repeat of each of the six time tasks above, 30 of the 32 tasks pass.

### Why the runs were stopped, and one failure that is probably false

The two runs were stopped five times in all while an agent worked, and resumed with `--resume`. No
finished result was lost. The cause (measured from the agents' transcripts): agents end their test
servers with `pkill`, and five times an agent ran `pkill -f "addon"`. Four of the stops came 5 to
6 seconds after such a command; the time of the fifth is known only to within four minutes, and
one such command falls in it. The runner's command line holds the path of this repository, so the
pattern matches it, and `pkill` spares only its own ancestors. So an agent ended the runner of the
other run, and an agent whose own runner was already stopped ended both. The sandbox profile had
no rule for signals.

The same gap can hurt a result. Agents ran `pkill -f "src/index.ts"` 177 times that night, and that
pattern matches the add-on that a parallel run is grading. Such a kill can only turn a pass into a
failure. Every failed hidden test of the night was read again:

- All failures of the comparison above (2 runs "before", 4 runs "raw with twin") and of `t09` are
  wrong values. They are real. "After" has no failure. The table above stands.
- `t02-default-description` is different. Its add-on "exited with code 0 before serving
  /manifest", and that result was written 8 seconds after the other run's agent ran
  `pkill -f "src/index.ts"`. The agent's own report says that the add-on served `/manifest`. This failure is probably false (inferred).

The sandbox now lets a run signal only its own processes, and the dry run's isolation probe checks
it (the probe failed before the rule: "could signal the benchmark runner", "could signal a process
of another run"). With the rule, two runners in parallel ran `t02`, `t05`, `t16` and `t20` once
each: both runners ended by themselves, all four runs pass (`t02` 4 of 4 hidden tests), and no
agent was refused when it stopped its own server. One run of `t02` does not prove that the first
failure was false, so the count above stays 24 of 26.

## What to do next (from these runs)

- 7 of 18 "after" projects fail their own format check and 2 fail lint, so the full `npm run verify`
  fails for 8 of 18 although the add-on is right. The agent leaves the project in that state.
- Repeat with more tasks and repeats before a claim about pass rate, cost or time.

## Files

| File | Contents |
| --- | --- |
| `before.md`, `after.md`, `raw-twin.md` | The runner's result tables for each run, with every run's cost, time and failed categories. |
| `projects.md` | For each kit and task: which helper the projects use, and whether their own checks pass. |
| `other-tasks-1.md`, `other-tasks-2.md` | The runner's result tables for the regression check on the other 26 tasks. |
| `analyse.mjs` | The script that wrote `projects.md` from the kept projects of a `--keep` run. |
