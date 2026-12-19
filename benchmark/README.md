# Agent benchmark

This benchmark measures how often a coding agent ships a working Clockify add-on from a
plain-language request, what that costs and which defects the acceptance tests catch. Each task
runs in two conditions:

- **platform**: the agent gets the add-on SDK, the Clockify SDK, the testkit, `create-clockify-addon`
  and its `build-clockify-addon` skill.
- **raw**: the agent gets a bare Node.js/TypeScript template, Clockify's REST API as OpenAPI and
  Clockify's Marketplace add-on documentation. It gets no SDK.

Both conditions get the same request, the same runtime contract ([CONTRACT.md](CONTRACT.md)), the
same prompt, model, effort, time cap and turn cap. Hidden acceptance tests then run the add-on
against the testkit twin (`emulateAddon` from `@apet97/clockify115-testkit`). They check only
observable behaviour: the changes the add-on makes in the workspace and what its views, actions
and pages return. They never read its code.

## Run it

```sh
npm run pair:build && npm run build      # once: the SDK, the Clockify SDK and the testkit
npm run bench:agents                     # the default 5-task sample, both conditions
npm run bench:agents -- --tasks all --jobs 4
npm run bench:agents -- --dry-run        # no agents: validate all 25 tasks and grade the reference solutions
```

`npm run bench:agents` is `node benchmark/run.mjs`. Options:

| Option | Default | Meaning |
| --- | --- | --- |
| `--tasks <ids>` | the default sample | Comma-separated task IDs or prefixes (`t01,t10`), or `all`. |
| `--sample default\|all` | `default` | The task set when `--tasks` is absent. |
| `--conditions` | `platform,raw` | Either or both conditions. |
| `--jobs N` | `2` | Runs in parallel. |
| `--agent "<command>"` | see below | The agent command, run in the scratch folder. `{prompt}` is replaced by the quoted prompt, `{maxTurns}` by the turn cap. `BENCH_AGENT` sets it too. |
| `--timeout-min` | `30` | Wall-clock cap per agent run; the process group is killed after it. |
| `--max-turns` | `80` | Turn cap passed to the agent. |
| `--sandbox auto\|on\|off` | `auto` | macOS `sandbox-exec` isolation (below). `auto` uses it when available. |
| `--out <dir>` | `benchmark/results/<run id>` | Where the results go (ignored by Git). |
| `--keep` | off | Keep scratch folders and grading logs. |
| `--dry-run` | off | Validate tasks and grade reference solutions without agents. Defaults to all tasks. |

The default agent command is

```sh
claude -p {prompt} --model claude-sonnet-5-5 --effort medium --permission-mode bypassPermissions --output-format json --max-turns {maxTurns}
```

### The default sample

A run with no `--tasks` covers five tasks: `t01-long-entry-flag` (webhook write and a setting),
`t10-hours-by-project` (paged reads), `t11-billable-amount` (money in a non-USD workspace currency),
`t17-week-total` (time zones and week start) and `t23-overtime-job` (a background job). It spreads
one task over each kind of work at a fifth of the cost of the full set, as the orchestrator decided
on 2026-12-19 together with Sonnet 5.5 as the default model. Every task in the sample has a
reference solution that the dry run grades. Use `--tasks all` for all 25. With 5 tasks, one task
moves a condition's pass rate by 20 points, so read the sample as a smoke run, not a measurement.

## What each run does

1. Builds each condition's `node_modules` once per run by copying the dependency closure of its
   packages out of this repository's install (copies, not links, so nothing resolves back here).
2. Creates a scratch folder for each task and condition under the system temporary directory,
   outside this repository: the condition's template, its `node_modules` (an APFS clone on macOS),
   `TASK.md` (the request followed by `CONTRACT.md`), and the skill (platform) or the API docs (raw).
3. Runs the agent there with the time and turn caps and `npm_config_offline=true`.
4. Copies `grader/` and the task's hidden test into `<scratch>/.grade/`, and only then runs it with
   `node --test`. The grader starts the add-on with `npm start`, reads its manifest, connects it to
   a fresh twin, installs it and exercises it.
5. Records per hidden test whether it passed and, if not, its defect category; the agent's cost,
   tokens and turns from its JSON output; and its duration.
6. Writes `results.json` and `results.md`: the baseline per condition (pass rate, hidden tests
   passed, cost, cost per passing add-on, median minutes overall and for passing runs, tokens),
   defects by category, a paired comparison on the same tasks (both, platform only, raw only,
   neither, the exact sign test on discordant pairs, the points one task is worth, and the time
   ratio only over tasks both passed) and one row per run.

A run passes only when every hidden test passes. Statuses: `passed`, `failed`, `timeout`,
`outage` (the agent stopped on a service error such as overload or a usage limit; excluded from
pass rates and pairs) and `harness-error` (the test's own setup was refused by the twin; a
benchmark defect, also excluded).

Defect categories: `setup` (did not start or serve a manifest; every test of the task counts),
`manifest`, `lifecycle`, `auth`, `read`, `write`, `webhook`, `job`, `money`, `time`, `resilience`
and `other`.

## Isolation, and what it cannot do

- On macOS, the agent runs under `sandbox-exec` with read and write access to this repository and
  `clockify-ts-sdk` denied, so it cannot open the hidden tests, the reference solutions or the SDK
  sources. While it is graded, the add-on runs under a profile that allows only loopback network.
- The agent's own network cannot be limited to its model API: the sandbox cannot filter by host
  name, so outbound network stays open while the agent runs (including the npm registry, though
  `npm_config_offline=true` is set and the prompt says there is no network). Elsewhere than macOS
  there is no sandbox at all; run it in a container to get one.
- A sandbox inside the agent (for example its own Bash sandbox) may fail under `sandbox-exec`. Use
  `--sandbox off` in that case and keep the repository out of the agent's reach some other way.
- Scratch folders are separate per task and condition, so runs cannot see each other.

## Layout

| Path | Contents |
| --- | --- |
| `tasks/<id>/request.md`, `task.json` | The 25 requests and their categories. This is all the agent sees of a task. |
| `CONTRACT.md` | How the add-on is started and called. Appended to every request. |
| `hidden/<id>.test.mjs` | The hidden acceptance tests. |
| `grader/` | The twin harness (`twin.mjs`), synthetic fixtures, the test reporter and a do-nothing stub add-on. |
| `templates/platform`, `templates/raw` | What each scratch folder starts from. |
| `solutions/<id>/platform`, `raw`, `wrong` | Reference solutions, and a deliberately wrong one for `t10`. |
| `lib/` | Toolkit builder, results table and a fake agent. |

## The dry run

`--dry-run` runs no agent. For each task it checks the files, grades the stub add-on (the hidden
tests must run against the twin without a harness error, and must fail), grades every reference
solution (it must pass) and the wrong one (it must fail). Reference solutions exist for t01, t10
and t20 (platform) and t11, t17 and t23 (raw), so both conditions are shown to be passable. It
writes `dry-run.md` and `dry-run.json` and exits non-zero when a check fails.

To prove the runner end to end without model calls, run the fake agent, which copies a reference
solution into the scratch folder:

```sh
node benchmark/run.mjs --sandbox off --tasks t01,t10,t11 --agent "node $PWD/benchmark/lib/fake-agent.mjs"
```

## Twin limits that shaped the tasks

The twin answers only what it has recorded and answers other requests with 501. The tasks avoid
those gaps, and `CONTRACT.md` tells agents to try another endpoint on a 501. Measured while
building the tasks: creating a time entry without a description, with a project or tags, or as a
running timer answers 501, as does changing an entry's project or tags and creating a project with
a client or a rate. Detailed and summary reports answer 501 for a workspace whose currency is not
USD, and listing a user's entries with a `start`/`end` filter answers 501 when the user's profile
time zone is not UTC. Updating an entry's description, billable flag or times, creating tags,
clients, projects and tasks, archiving and renaming tags, deleting entries and paged reads work.

## Add a task

Add `tasks/<id>/request.md` and `task.json` (`id`, `title`, `categories`), and `hidden/<id>.test.mjs`
using `openTwin` from `grader/twin.mjs`. Seed data with `grader/fixtures.mjs` and wrap each
assertion in `check(<category>, ...)`. Then run `--dry-run --tasks <id>`. Update the count check in
`run.mjs` if the set grows beyond 25.
