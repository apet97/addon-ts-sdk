# All 33 tasks with and without the kit, run 2 (2026-12-22)

**Result.** Only 43 of 98 right projects (44 %) pass the check that the kit gives them, `npm run verify`. The goal was 90 %, so this run misses it. The add-ons themselves are nearly all right: with the kit, 98 of 99 runs pass every hidden test (99 %). Without it, 27 of 33 runs do (82 %), and with the offline Clockify alone 31 of 33 (94 %). A project is called right here when it passes every hidden test of its task.

- All six tasks that fail without the kit pass with it, in all three runs. The gain over `raw` is more than chance. The gain over the offline Clockify alone is smaller, and chance can explain it.
- 39 of the 98 agents ran `npm run verify`, and 36 of these 39 projects pass it. Of the 59 projects whose agent did not run it, 7 pass. The kit made the difference: in two small runs with another version of it, all 16 agents ran the check.
- 25 projects stop at start code that this benchmark itself gives to the agent. If only this fault were gone, at most 49 of 98 would pass (50 %). So it is not the only cause.

## The question

What does the kit add? Three agents get the same request: one with the public documents and the API description of Clockify (`raw`), one with these and the offline Clockify to test against (`raw-twin`), and one with the kit (`platform`).

## What was measured

- 33 tasks. `raw` and `raw-twin` once each (66 runs), `platform` three times (99 runs).
- Agent: `claude -p` with `claude-sonnet-5-5`, effort medium, at most 30 minutes and 80 turns, Claude Code 2.1.355.
- Two commits of addon-ts-sdk: `23bb433c` for the runs without the kit, `e818b4fe` for the runs with it. Both use clockify-ts-sdk `ff9a97d8`. The tasks, the hidden tests, the grader, the runner, the documents that the agents get and the lock file are the same in both, byte for byte: `git diff --stat 23bb433c e818b4fe -- benchmark/CONTRACT.md benchmark/tasks benchmark/hidden benchmark/grader benchmark/lib benchmark/run.mjs benchmark/templates MARKETPLACE_DOCS .clockify-ts-sdk-ref package-lock.json ':!benchmark/lib/*.test.mjs'` prints nothing.
- The runs with the kit took from 14:20 to 16:32 on one Mac with Node 26.13.0, three at a time.
- After the hidden tests, the runner started `npm run verify` in each finished project of `platform`.

## Numbers

| Measure | `raw` | `raw-twin` | `platform` |
| --- | --- | --- | --- |
| Runs that pass every hidden test | 27 of 33 (82 %) | 31 of 33 (94 %) | 98 of 99 (99 %) |
| 95 % interval for tasks | 67 % to 94 % | 85 % to 100 % | 97 % to 100 % |
| Hidden tests passed | 94 of 106 | 102 of 106 | 317 of 318 |
| Right projects that pass their own `npm run verify` | none has one | none has one | 43 of 98 (44 %) |
| Right projects that would pass it with the benchmark's start code in the right format | – | – | at most 49 of 98 (50 %) |
| Right projects whose agent ran `npm run verify` | – | – | 39 of 98 (40 %) |
| Cost, total and for each passing run (USD) | 10.01 and 0.37 | 12.67 and 0.41 | 44.60 and 0.46 |
| Minutes for one run, median | 1.1 | 1.8 | 2.9 |
| Runs without a result | 0 | 0 | 0 |

The same tasks compared:

- `platform` against `raw`: +17.2 points (95 % interval +5.1 to +30.3, p = 0.031).
- `platform` against `raw-twin`: +5.1 points (95 % interval −2.0 to +15.2, p = 0.500).
- `raw-twin` against `raw`: +12.1 points (95 % interval +3.0 to +24.2, p = 0.125).

37 sessions of the runs without the kit were stopped and started again. They cost 2.01 USD more, which the table does not contain.

## Why most right projects do not pass the kit's own check

`npm run verify` checks the types, the spec, the project's tests, the lint rules and the format. At the end it plants bugs in a copy of the project and looks whether a test notices them. It stops at the first step that fails. 55 of the 98 right projects stop, none of them at its types or its tests:

| What stops the project | Projects | Caused by |
| --- | --- | --- |
| This benchmark's start code and the agent's own files are not in the format | 19 | the benchmark and the agent |
| A page of the add-on still shows only its title | 13 | the agent and texts of the kit |
| The code does something else than a decision in the spec says, for example it counts days in UTC | 7 | the agent |
| Only this benchmark's start code is not in the project's format | 6 | the benchmark |
| Only the agent's own files are not in the format | 2 | the agent |
| The spec lists a Clockify operation that the code never calls | 2 | the agent |
| A value has the type `any`, which the lint rules refuse | 2 | the agent |
| A bug in the list that the kit gave to the project no longer fits the changed code | 2 | the kit |
| The code reads the computer's clock and not the clock that a test can set | 1 | the agent |
| The kit reports a mistake that is none | 1 | the kit |

[own-verify.md](own-verify.md) names each project.

### Most agents do not run the check

In run 1, 91 of 96 agents ran `npm run verify`. Here 39 of 99 did. The others knew about it: 58 of these 60 saw the sentence "The add-on is done only when `npm run verify` passes" while they worked, and 57 say in their last message that they did not run it.

Two small runs looked for the cause (together 6.03 USD). Each has eight of the tasks once, the same agent, the same version of Claude Code and the same hidden tests as this run, but another version of the kit:

| The same eight tasks | The agent ran the check | Right projects that pass it |
| --- | --- | --- |
| This run, each task three times | 6 of 24 | 9 of 24 |
| The kit of run 1 (`b33f65cd`, with clockify-ts-sdk `914a33c8`) | 8 of 8 | 8 of 8 |
| The kit with repaired pages, and the repaired start code (`924918e9`) | 8 of 8 | 6 of 8 |

So the kit decides whether an agent runs the check, and not the newer Claude Code or the new hidden tests. The small runs do not show which part of it does that. The kit's main page for agents is the first suspect. It had 8,471 characters in run 1 and 12,216 in this run, and 97 of the 99 agents saw only its first part at the first look, because their shell cuts a long answer. In `924918e9` it has 7,867, and the generator, the type check and the tests end with that sentence.

The two projects that fail in the last row show two faults of the kit. In `t06`, a generated test reads a table that exists only when the add-on has a job. In `t14`, the last step of the check crashes on a Mac when a test process ends in the same moment in which the step stops it.

### The start code of this benchmark

Each agent of `platform` gets a README with the code for `src/index.ts`. Three lines of this code are not in the format that a generated project checks. 25 right projects have it word for word and stop there. This is a fault of the benchmark, not of the kit or of an agent. The code is repaired (`f5f523b8`), so run 3 starts from another text than this run.

### Pages that show only their title

13 projects stop because a page of the add-on is still the one that the generator wrote, with a title and nothing else.

- **Most of these pages are not needed.** 20 of the 33 tasks name a route and its JSON answer, but no page. 49 of their 60 projects have a page all the same, and 27 of these pages show only their title. Three agents wrote why: they thought that the generator needs a page for a route. It does not, and 11 projects have only the route. But the kit taught it that way: each of its three recipes with a view put the view into a page that the recipe did not write, and its page about the spec described a view as a route that sends "data to pages". Without the kit, all 40 agents add a page for the same tasks, but they write a small one.
- **In two projects the page is needed.** `t26` 3 and `t28` 1 should have a page that people use, and it is empty. The check found a real gap, which the hidden tests do not see.
- **The check has a gap too.** It lets a page with only a title pass when a view belongs to it. 29 of the 99 projects have such a page, and 11 of them pass the check.

### Faults of the kit

- `t15` 3, `t18` 2: a project can start from one of the kit's ready examples. The one for team reports, `team-report`, comes with a list of bugs that its tests must notice, and each entry names a text in the code. In `t18` 2 the agent added a second view for admins. After that, the text of one entry was in the file twice, and the check refused the list. The agent ran the check four times and found no way out. In `t15` 3 the agent changed the code, and the text of an entry was gone.
- `t25` 1: the check said that the add-on reads only the first page of a report (`E_FIRST_PAGE`). The add-on reads every page. The check did not know one of the two ways to write that request.

## The failures without the kit

- **`t04-client-tag`, `t06-cap-entry-length` and `t08-ticket-keys` (`raw`)**: the add-on calls `/workspaces/…` without `/v1`, so no request reaches Clockify. The address in the token has no `/v1`, and the API description names it in each path. An agent that can try the add-on against the offline Clockify finds this: all three tasks pass in `raw-twin`.
- **`t17-week-total` (`raw` and `raw-twin`)**: 5.5 hours in place of 6.5. Clockify's list takes the bounds of a window as clock times in the time zone of the caller. The add-on sends them as UTC, so it loses entries at the edge of the week.
- **`t31-payroll-week` (`raw`) and `t32-under-hours` (`raw` and `raw-twin`)**: the same trap. The offline Clockify answers as Clockify does, but an agent has to ask the right question to see it. The kit reads the entries of a window with `timeEntriesIn`, which does not have this fault.

## The failure with the kit

**`t20-admin-archive-tag`, run 1**: the request says that the answer is `{ "archived": true, "tagId": "..." }`. The add-on archives the tag and sends this answer with one more field, `message`. The three other hidden tests pass, and so does `npm run verify`, which does not know the request. The kit's page about actions had suggested the field: it said that an action returns `{ ok: true }` or `{ message }`.

## What the numbers do not show

- **Two parts, two commits.** The runs without the kit were made first, while the kit was still being finished. What their agents get is the same on the later commit.
- **One run for each task without the kit.** A single run says little about one task. The intervals above show how wide the uncertainty is.
- **37 of the 66 runs without the kit were started again before any result was known**: 32 because the usage limit of the account was reached, 3 because of too many processes on the computer, 2 because the runner was ended by mistake. No result was replaced.
- **The minutes of the runs with the kit are too high.** From about 15:27 on, other work ran on the same computer. The 56 runs that ended before have a median of 2.4 minutes, the 43 runs after it 3.4. No run and no check reached a time limit, so we think that pass or fail does not depend on it.
- **Not one series with run 1.** There, 94 of 96 runs with the kit passed every hidden test, and 89 of the 94 passed their own check. But the hidden tests, the grader and the text that each agent gets changed between the two (see the [report of run 1](../2026-12-22-run-1/README.md)). For example, in run 1 the tokens of four tasks named a time zone, which Clockify never does. Here no token names one, and a test of the benchmark checks this for an owner, an admin and a member.
- **A project can pass its own check with weak tests.** The last step planted 304 bugs in the 44 projects that reach it, and the tests of these projects missed 178. In `npm run verify` that is only a warning.
- **Hidden tests cover what they were written for.** An add-on that passes them can still be wrong.

## What changed after this run

- **The benchmark:** the start code in its README has the format that the project checks. A test keeps it that way.
- **The kit's pages for agents:** the main page and the recipes are shorter than what an agent's shell shows at once. They say that a view and an action work without a page, the recipes show it, and they say that an action returns exactly what the request asks for.
- **The generator:** a test, a type check and the generator itself end with the sentence that the add-on is done only when `npm run verify` passes.
- **The check:** it refuses a page that shows only its title, and it says that a route needs no page. `E_FIRST_PAGE` knows both ways to write the request of a report. An entry in the list of bugs can stand for every place of its text, and a message says what to do with an entry that no longer fits.
- **The two faults from the small run:** the generated test reads the table of jobs only when the add-on has a job. The last step no longer crashes on a Mac.

Run 3 repeats `platform` with these changes. Its rule was written before this run ended: at least 90 % of the right projects pass their own `npm run verify`.

## Files

- `results-raw.md`: the runner's table for the 66 runs without the kit.
- `results-platform.md`: the runner's table for the 99 runs with it.
- `own-verify.md`: how `npm run verify` ended in each project.
