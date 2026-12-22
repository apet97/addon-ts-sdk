# Agent benchmark

This benchmark measures how often a coding agent ships a working Clockify add-on from a
plain-language request, what that costs and which defects the acceptance tests catch. Each task
runs in up to three conditions:

- **platform**: the agent gets the add-on SDK, the Clockify SDK, the testkit, `create-clockify-addon`
  and its `build-clockify-addon` skill.
- **raw**: the agent gets a bare Node.js/TypeScript template, Clockify's REST API as OpenAPI and
  Clockify's Marketplace add-on documentation. It gets no SDK.
- **raw-twin**: everything raw gets, plus the local Clockify twin to test its add-on before it
  finishes: the testkit package (`@apet97/clockify115-testkit`, with its README) and
  `twin/twin.mjs`, a helper that runs `npm start` against a fresh twin the way the grader does
  (`npm run twin` for a smoke check, `startTwin()` for its own scripts). It gets no SDK, no
  add-on kit, no skill and no platform docs. The twin embeds the recorded Clockify behaviour it
  answers from, but the agent gets no behaviour-model document. This condition separates what
  the platform adds from what a local Clockify alone adds.

Every condition gets the same request, the same runtime contract ([CONTRACT.md](CONTRACT.md)), the
same prompt, model, effort, time cap and turn cap. Hidden acceptance tests then run the add-on
against the testkit twin (`emulateAddon` from `@apet97/clockify115-testkit`). They check only
observable behaviour: the changes the add-on makes in the workspace and what its views, actions
and pages return. They never read its code.

## Run it

```sh
npm run local:setup && npm run build     # once: the Clockify SDK and the testkit, then the SDK
npm run bench:agents                     # the default 5-task sample, platform and raw
npm run bench:agents -- --tasks all --jobs 4
npm run bench:agents -- --tasks all --conditions all --repeat 3 --jobs 4 --out benchmark/results/r3
npm run bench:agents -- --tasks all --conditions all --repeat 3 --jobs 4 --out benchmark/results/r3 --resume
npm run bench:agents -- --dry-run        # no agents: validate all 33 tasks and grade the reference solutions
npm run bench:agents:test                # tests of the benchmark's own code
```

`npm run bench:agents` is `node benchmark/run.mjs`. Options:

| Option                    | Default                      | Meaning                                                                                                                                                           |
| ------------------------- | ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--tasks <ids>`           | the default sample           | Comma-separated task IDs or prefixes (`t01,t10`), or `all`.                                                                                                       |
| `--sample default\|all`   | `default`                    | The task set when `--tasks` is absent.                                                                                                                            |
| `--conditions`            | `platform,raw`               | Any comma-separated subset of `platform`, `raw` and `raw-twin`, or `all`.                                                                                         |
| `--repeat N`              | `1`                          | Run every (task, condition) N times, each in its own fresh scratch folder.                                                                                        |
| `--resume`                | off                          | Reuse the runs already finished in `--out` (each run's `runs/<task>__<condition>__r<k>/result.json`) and run only the rest. Outages are run again. Needs `--out`. |
| `--jobs N`                | `2`                          | Runs in parallel.                                                                                                                                                 |
| `--agent "<command>"`     | see below                    | The agent command, run in the scratch folder. `{prompt}` is replaced by the quoted prompt, `{maxTurns}` by the turn cap. `BENCH_AGENT` sets it too.               |
| `--timeout-min`           | `30`                         | Wall-clock cap per agent run; the process group is killed after it.                                                                                               |
| `--max-turns`             | `80`                         | Turn cap passed to the agent.                                                                                                                                     |
| `--sandbox auto\|on\|off` | `auto`                       | macOS `sandbox-exec` isolation (below). `auto` uses it when available.                                                                                            |
| `--deny <paths>`          | `$BENCH_DENY`                | More folders, comma-separated, that no agent may read or write.                                                                                                   |
| `--out <dir>`             | `benchmark/results/<run id>` | Where the results go (ignored by Git).                                                                                                                            |
| `--keep`                  | off                          | Keep scratch folders and grading logs.                                                                                                                            |
| `--dry-run`               | off                          | Validate tasks and grade reference solutions without agents. Defaults to all tasks.                                                                               |

The default agent command is

```sh
claude -p {prompt} --model claude-sonnet-5-5 --effort medium --permission-mode bypassPermissions --output-format json --max-turns {maxTurns}
```

### Measuring an older kit

`BENCH_TOOLKIT_FROM=<checkout>` copies each toolkit from another built checkout of this repository, set up
with its own `clockify-ts-sdk` (`npm run local:setup`), in place of this one. The tasks, the hidden tests and the grader's twin
stay those of this checkout, so two runs differ only in what the agent was given. `results.md` names the
commits in its "Toolkit built from" line.

### The default sample

A run without `--tasks` covers one task for each kind of work, at about a sixth of the cost of all 33:

| Task                   | Kind of work                          |
| ---------------------- | ------------------------------------- |
| `t01-long-entry-flag`  | A webhook write and a setting         |
| `t10-hours-by-project` | Paged reads                           |
| `t11-billable-amount`  | Money in a non-USD workspace currency |
| `t17-week-total`       | Time zones and week start             |
| `t23-overtime-job`     | A background job                      |

The dry run grades a reference solution for each task in the sample. Use `--tasks all` for all 33.
With 5 tasks, one task moves the pass rate of a condition by 20 points. Read the sample as a smoke
run, not a measurement.

## What each run does

1. Builds the `node_modules` of each condition once per run. It copies the dependency closure of
   the condition's packages from the install of this repository. Copies, not links, so nothing
   resolves back here.
2. Creates a scratch folder for each task, condition and repeat in the system temporary directory,
   outside this repository. The folder holds the condition template, its `node_modules` (an APFS
   clone on macOS), `TASK.md` (the request, then `CONTRACT.md`), and the skill (platform) or the
   API docs (raw, raw-twin). Runs go in repeat-major order: every task and condition once, then
   again. So an interrupted run holds whole rounds.
3. Runs the agent in that folder under the sandbox profile of the run (below), with the time and
   turn caps and `npm_config_offline=true`. `TMPDIR`, `CLAUDE_CODE_TMPDIR` and the npm cache point
   at the temp folder of the run.
4. Copies `grader/` and the hidden test of the task into the grading folder of the run. That folder
   is a sibling of the scratch folders in the work root, and no agent can read it. Then it runs the
   test with `node --test`. The grader starts the add-on with `npm start` under the same profile,
   offline. It reads the manifest, connects the add-on to a fresh twin, installs it and tests it.
5. Puts the scratch folder back to its state from before the grading and runs `npm run verify` of
   each project in it that has this script (the folder itself and the folders directly in it), under
   the profile of the agent and for at most 10 minutes.
6. Records, for each hidden test, whether it passed and, if not, its defect category. It also
   records the cost, tokens and turns from the agent's JSON output, the duration, how each `verify`
   ended, and what the twin refused. The record of each run is
   `runs/<task>__<condition>__r<k>/result.json`, and `--resume` reads it. Next to it are the agent
   output, `source/` (the project as it was graded, without packages and built files), `server.log`
   (what the add-on printed while it was graded) and `verify.log`.
7. Writes `results.json` and `results.md` (below).

## Results and statistics

A run's results are not committed, but a report of one is:

- [`reports/2026-12-22-run-3`](reports/2026-12-22-run-3/README.md): all 33 tasks with the repaired kit, twice each, and whether each project passes its own `npm run verify`.
- [`reports/2026-12-22-run-2`](reports/2026-12-22-run-2/README.md): all 33 tasks with and without the kit, and why most projects do not pass their own `npm run verify`.
- [`reports/2026-12-22-run-1`](reports/2026-12-22-run-1/README.md): all 32 tasks with the kit, and whether each project passes its own `npm run verify`.
- [`reports/2026-12-21-time-window`](reports/2026-12-21-time-window/README.md): the kit before and after the time-window work, on six time tasks.

The task is the unit of analysis. Repeats of one task are not independent, so every interval and
test resamples or permutes tasks, not runs.

- **Baselines per condition**: passing runs over scored runs and that pass rate with a Wilson 95%
  interval (which treats runs as independent, so it is too narrow when tasks repeat); the **task
  mean pass rate**, the mean over tasks of each task's pass fraction across its scored repeats,
  with a 95% percentile bootstrap interval over tasks (4000 resamples, fixed seed); tasks that
  always and never passed; tasks that flipped; hidden tests passed; outages, harness errors and
  timeouts; cost, cost per passing run, median minutes overall and for passing runs, and tokens.
- **Own verify of the right projects**: how many projects that passed every hidden test also pass
  their own `npm run verify`.
- **Pass fraction per task** (with `--repeat` above 1): passes over scored repeats, per condition.
- **Defects by category.**
- **Paired comparisons** for each pair of selected conditions (platform − raw, platform − raw-twin,
  raw-twin − raw), over the tasks scored in both. The headline is the mean per-task pass-rate
  difference, with a bootstrap 95% interval over tasks and a two-sided paired permutation test
  (exact sign flips of the per-task differences up to 20 non-zero tasks, 20000 seeded Monte Carlo
  flips beyond). It also gives the per-task **majority** outcome (a task passes when more than
  half its scored repeats pass; a tie is not a pass) as both, A only, B only and neither, with the
  exact sign test on the discordant tasks. With one repeat the two views coincide and match the
  earlier single-run sign test. The time ratio uses each task's median time over passing runs,
  only for tasks both conditions passed. `summary.paired` in `results.json` keeps the earlier
  platform/raw field names (`platformOnly`, `rawOnly`, `differencePoints`, `signTestP`,
  `medianRawOverPlatformTime`), all on the majority outcome.
- **Run-to-run flips** (with `--repeat` above 1): each (task, condition) whose scored repeats
  disagree, with its statuses in repeat order.
- **Harness errors**: the failing setup step of every run with that status.
- **Emulator gaps**: each request of a run that the twin refused with 501 `emulator_unknown`, with its
  operation, parameter and reason. A request without an operation went to a path that Clockify's API
  does not have.
- **Runs**: one row per run, with its repeat number.
  - **Status** ends with "met an emulator gap" when the twin refused a request of the run.
  - **Own verify** is `passed`, `failed at` or `timed out at` with the last script that `npm run verify`
    started, `none` without that script, or a dash when nothing was measured (`notVerified` in
    `result.json` says why).

A run passes only when the grader finishes in time, reports as many tests as the hidden file
declares (its top-level `test(` calls), and every test passes. A grading timeout or a missing test
makes the run `failed`. Its record then has a `(grading)` test that gives the reason.

| Status          | Meaning                                                                                                      |
| --------------- | ------------------------------------------------------------------------------------------------------------ |
| `passed`        | Every hidden test passed.                                                                                    |
| `failed`        | A hidden test failed, or grading timed out or lost a test.                                                   |
| `timeout`       | The agent run hit its time cap.                                                                              |
| `outage`        | The agent stopped on a service error, such as overload or a usage limit. Excluded from pass rates and pairs. |
| `harness-error` | The twin refused a request of the test itself. A benchmark defect, also excluded.                            |

Only what the CLI reports decides an outage: `api_error_status` 429 or 5xx in its JSON, a
`terminal_reason` or `subtype` that names an API, rate-limit, usage-limit or network error, or a
stderr line that starts with the CLI prefix `API Error` or `Error:` and names one. The runner never
reads the agent's answer (`result`) for this. The tasks are about 429s and 501s, and an agent that
explains its retry logic must not turn a failed run into an excluded one.

Defect categories: `setup` (did not start or serve a manifest; every test of the task counts),
`manifest`, `lifecycle`, `auth`, `read`, `write`, `webhook`, `job`, `money`, `time`, `resilience`
and `other`.

## Isolation, and what it cannot do

- On macOS, each run gets its own `sandbox-exec` profile. Reading file contents, listing folders
  and writing are denied under: the whole bench work root (every scratch folder, every condition's
  toolkit, the temp and grading folders), every checkout of this repository and `clockify-ts-sdk`
  and the folders that hold them (from `git worktree list`), their git stores, the results folder,
  `/private/tmp` and the runner's temp folder, `~/.claude/projects` and `~/.codex` (other sessions'
  transcripts), and whatever `--deny` or `BENCH_DENY` adds (comma-separated). The only exceptions
  are the run's own scratch folder, its own temp folder and its own Claude session folder (read and
  write), and its own condition's toolkit and the Node installation (read). File metadata stays
  readable, so path lookups through a denied parent work. The macOS per-user temp folder
  (`getconf DARWIN_USER_TEMP_DIR`), which `mktemp` uses whatever `TMPDIR` says, stays usable by
  name but cannot be listed, so a run cannot find other runs' randomly named files there. While it
  is graded, the add-on runs under the same profile with only loopback network.
- A run can signal only processes of its own sandbox. Agents end their test servers with commands
  such as `pkill -f "src/index.ts"` and `pkill -f addon`. Before this rule (added 2026-12-21) such
  a command also ended the add-on that a parallel run was grading, and the second one ended the
  other run's runner, whose command line holds the repository path.
- A run leaves no process behind. Every process of a run has its working directory inside the
  run's folders, so the runner ends what it finds there: after the agent ends (a server the agent
  left running does not reach the grading), after the grading (the grader starts the add-on in a
  process group of its own, and a grader that times out does not stop it), and when the runner
  ends or is interrupted with Ctrl-C or `kill`. Before 2026-12-21 an interrupted run left its
  add-on servers running.
- The dry run proves this with a probe: a script, no model, run exactly as an agent is, under a
  platform run's profile while a raw run and its grading folder exist. It must fail to list `..`
  or the grading folders, to read or write the other run's folder, to read the raw toolkit, the
  other run's hidden test, the repository's hidden tests and solutions, the results folder and
  a file in `/tmp`, and to list the per-user temp folder; it must succeed reading and writing its
  own folders, creating a file in the per-user temp folder and reading its own toolkit. It must
  fail to signal the runner and a process under the other run's profile, and must end a process
  that it started and write a here-document in zsh (the run's `TMPPREFIX` points into its own
  temp folder; zsh's default is under `/tmp`).
- Anything else the user account can read stays readable (other folders in the home directory,
  for example). Put copies of the hidden tests only in denied places, or add their folders with
  `--deny`.
- The agent's own network cannot be limited to its model API: the sandbox cannot filter by host
  name, so outbound network stays open while the agent runs (including the npm registry, though
  `npm_config_offline=true` is set and the prompt says there is no network). Elsewhere than macOS
  there is no sandbox at all; run it in a container to get one.
- A sandbox inside the agent (for example its own Bash sandbox) may fail under `sandbox-exec`. Use
  `--sandbox off` in that case and keep the repository out of the agent's reach some other way.
- Scratch, temp and grading folders are separate per task, condition and repeat, and the profile
  keeps each run out of the others' folders.

## Layout

| Path                                                        | Contents                                                                                                                                                                                      |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tasks/<id>/request.md`, `task.json`                        | The 33 requests and their categories. This is all the agent sees of a task.                                                                                                                   |
| `CONTRACT.md`                                               | How the add-on is started and called. Appended to every request.                                                                                                                              |
| `hidden/<id>.test.mjs`                                      | The hidden acceptance tests.                                                                                                                                                                  |
| `grader/`                                                   | The twin harness (`twin.mjs`), synthetic fixtures, the test reporter and a do-nothing stub add-on.                                                                                            |
| `templates/platform`, `templates/raw`, `templates/raw-twin` | What each scratch folder starts from. `templates/raw-twin/twin/twin.mjs` is the twin helper.                                                                                                  |
| `solutions/<id>/platform`, `raw`, `wrong`, `wrong-raw`      | Reference solutions, and deliberately wrong ones for `t10`, `t30` and `t33`. A platform solution holds only the spec, the handlers and its own tests; `lib/solutions.mjs` builds the project. |
| `lib/`                                                      | Toolkit builder, results table, statistics, run outcomes, process cleanup, tests and a fake agent.                                                                                            |

## The dry run

`--dry-run` runs no agent. For each task, it:

- checks the files;
- grades the stub add-on: the hidden tests must run against the twin without a harness error, and must fail;
- builds every platform reference solution in its scratch folder: the generator of the kit under test writes the
  project from `addon.spec.json`, and the written files go on top. Then it runs the project's own `npm run verify` under
  the run sandbox, as an agent does. It must pass, so a correct add-on made with the kit passes the kit's own checks;
- grades every reference solution, which must pass under the run sandbox;
- grades the wrong solutions. Each one must fail exactly the hidden tests that `lib/wrong-solutions.mjs` names for
  its planted fault, and pass all others. The wrong one of `t30` calls Clockify while it handles `INSTALLED`.

A platform reference solution exists for each of the 33 tasks, and a raw one for t11, t12, t17, t19, t23 and
t26–t33. So the dry run shows that both conditions can pass. This includes t12 and t19,
which depend most on twin gaps: the ranged entry list for a user outside UTC, and a 404 for an
unknown project. The dry run also runs the isolation probe above. On macOS the probe must pass. Another system has no
sandbox, so there the dry run says "not checked on this system" and counts the probe neither as a pass nor as a failure.
It builds the raw-twin toolkit and checks that its twin helper starts the stub add-on, installs it and opens its page.
It writes `dry-run.md` and `dry-run.json`. It exits non-zero when a check fails.

To test the runner end to end without model calls, run the fake agent. It builds a reference
solution in the scratch folder. Raw-twin uses the raw solution:

```sh
node benchmark/run.mjs --sandbox off --tasks t01,t10,t11 --agent "node $PWD/benchmark/lib/fake-agent.mjs"
```

## Twin limits that shaped the tasks

The twin answers only what it has recorded and answers other requests with 501. The tasks avoid
those gaps, and `CONTRACT.md` tells agents to try another endpoint on a 501. One gap matters for a
new task: `openTwin` uses recorded answers only, so the twin refuses an entry without a description.

Seed entries with `entry()` from `grader/fixtures.mjs`. It sets every key that Clockify returns, also
both rates: the twin refuses a report with amounts when one entry of its period has no rate.
`openTwin` gives the twin's own two entries their rates, and every entry the time zone of its person.

No recorded token of Clockify names a time zone, so the tokens of a test do not either. An add-on
finds a person's zone in their profile: `openTwin({ timeZone })` sets it for the owner, and everybody
else has UTC. For two viewers in two zones, call as the owner and with `{ role: "admin" }`.

## The twin's clock while grading

The twin keeps its own clock, starting at `2026-12-16T12:00:00Z`, and limits each add-on to 50
requests a second against it. `openTwin` advances that clock with real time (every 100 ms, by the
time elapsed), so the rate limit refills as it does in Clockify and an add-on that waits and
retries after a 429 recovers. Without it the clock stood still, a whole hidden-test file shared
about 50 requests, and a correct but chatty add-on failed. A test that needs a still clock passes
`openTwin({ clock: "manual" })` and calls `twin.emulator.advance` itself; calls to `advance` run one
at a time in both modes. Deliberate rate-limit tests inject 429s with `twin.emulator.inject`, which
counts requests rather than time, so they stay deterministic.

## Add a task

Add `tasks/<id>/request.md` and `task.json` (`id`, `title`, `categories`), and `hidden/<id>.test.mjs`
using `openTwin` from `grader/twin.mjs`. Seed data with `grader/fixtures.mjs` and wrap each
assertion in `check(<category>, ...)`. Then run `--dry-run --tasks <id>`. The runner takes whatever
tasks exist.

A step the test needs (such as `twin.create`) that the twin refuses is a `harness` failure. It can
depend on what the add-on did before, so the stub cannot always reveal it.
