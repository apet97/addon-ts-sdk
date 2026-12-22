# From a request to a verified add-on

This workflow takes a feature request written in plain language to an add-on that passes its
invariants, the local host and the readiness audit, with a preview bundle ready to deploy. A
person approves what will be built before any code exists. A developer or an agent runs the same
commands; the agent's version of this page is the skill reference
[`request-workflow.md`](../../create-clockify-addon/skill/references/request-workflow.md).

## The steps

| Step     | Command                                                                                                     | Result                                                                          |
| -------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Start    | `npx create-clockify-addon ./my-addon --workflow start --request "<request>"`                               | `workflow/request.md`, a starter `addon.spec.json` and `workflow/invariants.ts` |
| Describe | Edit `addon.spec.json` and `workflow/invariants.ts`                                                         | The spec and the business rules the request implies                             |
| Propose  | `npx create-clockify-addon ./my-addon --workflow propose`                                                   | `workflow/PROPOSAL.md`                                                          |
| Approve  | The reviewer runs `npx create-clockify-addon ./my-addon --workflow approve --by "<reviewer>"` at a terminal | `workflow/approval.json`                                                        |
| Generate | `npx create-clockify-addon ./my-addon --workflow generate`, then `npm install`                              | The project, its handler stubs and `tests/invariants.test.ts`                   |
| Complete | Write the handlers that the previous step lists                                                             | Business logic in `src/handlers/` and `src/lib/`                                |
| Verify   | `npx create-clockify-addon ./my-addon --workflow verify`                                                    | `npm run verify` with the invariants, then the offline local host               |
| Audit    | `npx create-clockify-addon ./my-addon --workflow audit`                                                     | The readiness report, including the static scope check                          |
| Preview  | `npx create-clockify-addon ./my-addon --workflow preview --dry-run`                                         | `dist/preview/` with the bundle and `preview.json`                              |

`npx create-clockify-addon ./my-addon --workflow run` runs every step that a command can do, in
order, and stops at the first one that is not done with the next thing to do: write a missing
file, wait for approval, `npm install`, complete a handler, fix a failed check. It never approves
and never deploys. Add `--json` to any step for a machine-readable report.

## The open questions

"Show managers who logged under their expected hours last week" has more than one valid reading. An
add-on that is built on the wrong one passes its own tests. So the proposal asks, for this request:

| Decision               | Question                                                |
| ---------------------- | ------------------------------------------------------- |
| `period.timeZone`      | In which time zone does a day, a week or a month start? |
| `period.weekStart`     | On which day does a week start?                         |
| `period.runningTimers` | Does a timer that is still running count?               |
| `period.entryTypes`    | Do breaks, holidays and time off count?                 |
| `people.viewers`       | Who may see the result or get the message?              |
| `people.covered`       | Whose records does the result contain?                  |
| `people.inactiveUsers` | Do deactivated users count?                             |

Other requests raise `period.rounding`, `money.amount`, `money.currency`, `records.archivedProjects`,
`records.deletedEntries` or `delivery.lostAnswer`. These ask what happens later, or what a word means:

| Decision             | Question                                                                         | Asked for                                                                                               |
| -------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `limits.carryOver`   | What happens to the part of a limit that is left when its period ends?           | Time or balances, and words such as "retainer", "unused hours" or "rollover"                            |
| `limits.budget`      | Which budget of a project does the add-on follow, and what counts in it?         | A read of projects, and "budget" or "estimate", when no setting and no input of the add-on is a budget  |
| `period.billable`    | Does time count that is not billable?                                            | Time, and words such as "retainer", "hours used" or "a report for clients"                              |
| `period.lateTime`    | Does time count that somebody logs after its period has ended?                   | Time that a scheduled job reads and a table keeps, and words such as "monthly" or "target"              |
| `settings.change`    | What does a new setting do to a period that is over and to a message that waits? | Settings, and a scheduled job with a table or a service that gets data                                  |
| `records.handEdits`  | What happens to a value that somebody set by hand?                               | A rate, a budget or a project that a webhook or a scheduled job writes, or words such as "keep in sync" |
| `records.balance`    | Is a figure for a time-off balance the new balance, or is it added?              | `balances.update`                                                                                       |
| `records.duplicates` | When is a record a duplicate of another one?                                     | New entries or expenses, and words such as "duplicate" or "saved twice"                                 |
| `records.undo`       | What does taking back do with a record that somebody changed?                    | Writes, and "undo" or "take back"                                                                       |
| `money.rateSince`    | From which day does a new rate count?                                            | An operation that sets a rate                                                                           |
| `request.measure`    | Which figure does a word such as "far below" or "forgotten" stand for?           | Such a word, when no number field of the settings form gives the figure                                 |

Each question shows fixed example data and what each option does to it.
The spec raises most questions. Some need a word of the request too, so that a request about hours
gets no question about money. No word answers or removes a question. The words are English: the
proposal lists the questions that only lack the word under "Not asked", and `propose` and `approve`
print them.

A number field of the settings form raises `settings.zero`. Clockify stores a field that an admin
empties as 0, so the proposal asks what 0 does.

A request that names Cloudflare, Node.js, PostgreSQL or SQLite raises `hosting.platform` when the
spec has another `runtime` or `store`. The creator then refuses a spec that does not have the
recorded answer.

Each answer goes into `decisions` in `addon.spec.json`, with `by: "answered"` when the requester gave
it. An answer that the author chose has `by: "defaulted"` and a `reason`, and the proposal says so.
`approve` refuses with `E_WORKFLOW_UNDECIDED` until each question has an entry. An entry with
`by: "open"` says what the code does while nobody has decided. It is no answer: `approve`, `--ready`
and `--deploy` refuse it. The project's code reads the choices from `src/generated/decisions.ts`.

## What `propose` refuses

A correction after the approval needs a second approval. So `propose` checks everything that a later
step would refuse and that needs no generated code: the plan that each operation needs, the store,
the key, the migrations, the types and options of `workflow/invariants.ts`, and each action, view,
page, webhook and setting that its steps name. It refuses with `E_WORKFLOW_FINDINGS`, gives every
finding with its advice in one list, and writes no proposal. `approve` checks the files again. The
[creator README](../../create-clockify-addon/README.md#request-workflow) lists the findings.

## What the reviewer approves

`workflow/PROPOSAL.md` is generated from the request, the spec and the invariants, so it always
matches them. It shows:

- the request, word for word
- the [open questions](#the-open-questions) of the request, each with an example and its answer
- the add-on: pages and who can open them, each route with its method, path and access level (also
  one that only starts a job), webhooks and their events, jobs, lifecycle hooks, stored tables and
  the manifest scopes
- the settings, each with its default, its description and who can change it
- the plan of API effects: each Clockify operation the add-on calls, its request, whether it
  reads or writes, the scope it needs, and whether a retry is safe, each claim with its evidence
  label from the behaviour model in `@apet97/clockify115-sdk/behavior`
- the invariants, the steps that exercise them and the faults injected between steps
- risks: each operation that deletes or overwrites a record in Clockify, with who can start it,
  writes that a retry could apply twice, operations without evidence of add-on access,
  fields that need a higher plan than the lowest plan of the add-on, tables that uninstall does not
  empty, a page that is open to other people than the recorded viewers, and a missing description or icon
- after an earlier approval, the changes since then: scopes, operations, webhooks, handlers, job
  states, migrations, invariants, decisions and each other field of the spec

The list of changes compares the files with the copy that `workflow/approval.json` keeps of what was
approved. It also names a migration that the change needs: for another store, for a dropped job state,
and for an approved migration whose statements changed. The digest covers the list, so the approval of
an old proposal does not approve a new one. The record holds a hash of its digest, its list and its copy. When it
has no copy, or when one of these was edited, the proposal says that the changes are unknown and asks for
a full review. The hash finds an edit; it is no signature. When
nothing changed, `propose` prints one line and says so.

The approval records the reviewer's name and a digest of the request, the spec, the invariants
and the proposal. If any of them changes afterwards, `generate`, `verify`, `audit` and `preview`
refuse with `E_WORKFLOW_UNAPPROVED` until the new proposal is approved. When an invariant turns out
to be wrong during the build, change it and get a new approval rather than weakening it.

`approve` shows the proposal digest and the questions that were not asked. It asks the reviewer to type a one-time code back, and it
records `mode: "attended"`. It refuses with `E_WORKFLOW_APPROVAL` when stdin or stderr is not an
interactive terminal, or when a variable that coding agents or CI set is present (`CLAUDECODE`,
`CLAUDE_CODE_ENTRYPOINT`, `CODEX_SANDBOX`, `CODEX_SANDBOX_NETWORK_DISABLED`, `CODEX_THREAD_ID`,
`OPENCODE`, `AI_AGENT`, `CI`). An agent shows the proposal to a person and waits; it never approves
its own proposal. `--unattended` (`unattended: true` from code) records an approval without the
confirmation and marks it `mode: "unattended"`, as does a record without `mode`. The `run` output
says so, the audit's `approval` check warns, and the preview lists it as a blocker until a person
approves at a terminal. The terminal check keeps an agent that follows the documented steps from
recording a person's approval. It does not authenticate anyone: a process that fakes a terminal
or writes `approval.json` itself can still produce an attended record, so a team that needs proof
of who approved keeps `workflow/approval.json` under review in version control, for example in a
signed commit by the reviewer.

## Verification and the preview

`verify` first checks that `package.json` still holds the generated scripts that `npm run verify`
reaches, then runs `npm run verify`: type checks, the spec and scope declarations, lint, format and
the project's tests. It then runs the approved invariants itself: it writes a runner from the
generator's template into a temporary folder, checks that `workflow/invariants.ts` still has the
hash the approval recorded, and checks the invariants with seeded random steps against the
Clockify twin, with its faults and removal. An edited `tests/invariants.test.ts` or verify script
therefore cannot hide a broken invariant, and neither can Node options in an `.npmrc`. The project's
own invariants test skips itself during this step, so the runs take their time once. An invariant can
also be too weak to break: "answers 200 and returns a list" holds with hours that are always 0. So
`npm run verify` ends with [planted bugs](../../create-clockify-addon/README.md#planted-bugs). It
changes one thing in a copy of the project and runs the tests on it. By itself, `npm run verify`
stops this after 60 s and warns for each bug that no test notices. Here it has no time limit, and the
`planted` check fails on such a bug. Last, `verify` runs the [local host](local-host.md) with
`--offline`: install, open and screenshot every page, uninstall, and check that no data remains.
Inside an outer sandbox where `sandbox-exec` cannot nest, pass `--no-offline` (`offline: false`
from code); the host still refuses non-loopback fetches. The `twin` check fails when the Clockify
twin refused a request of the add-on with 501 in any of these runs, because the offline result says
nothing about that operation. A passing verify records
`workflow/verified.json` with the approval digest and a digest of `package.json`, `src/` and
`tests/`. `audit` is the readiness check (`--ready`) plus an `approval` check; when it passes after
a passing verify of the same code, it adds an `audit` entry to that record.

`preview` builds `dist/preview/`: for Node, one self-contained `server.mjs` and a Dockerfile; for
Workers, `worker.js` and a `wrangler.toml`. `preview.json` records the approval digest, the
bundle hash, the exact deploy commands and anything that blocks a real deploy, such as a
placeholder key or D1 database ID, an unattended approval, or code that has not passed `verify`
and then `audit` since the approval. The preview fails (`ok: false`, exit code 1) until verify and
the audit have passed for the current code. `--dry-run` starts a Node bundle offline with throwaway
settings and checks that it serves the generated manifest. Deploying the preview and installing it
in a developer workspace from `<preview-url>/manifest` is a separate decision for a person; see
[Deployment and operations](deployment-and-operations.md).

## Worked example

[`examples/short-entries`](../../examples/short-entries/workflow/PROPOSAL.md) went through every step: its
`workflow/` folder holds the request, the approved proposal, the approval and the invariants. Its
first verification failed an approved invariant (raising the minimum did not list entries that
became short), and the fix changed the spec, so the proposal was approved again before the run
passed. Later seeded runs with repeated deliveries found that its `once` webhook dropped a change
back to an earlier length, because the payload equalled an earlier one; the spec moved to
`reconcile` with `timeEntries.get`, and the proposal was approved a third time.

[`examples/long-entry-flag`](../../examples/long-entry-flag/workflow/PROPOSAL.md) took the request
"flag a time entry longer than 10 hours with the tag long-entry and list this week's flagged entries
for admins" through every step. Its webhook adds the tag with `timeEntries.update`.

Until version 1.4 is on npm, work from source. Set up a checkout as the
[README](../../README.md#build-your-first-add-on) shows: `npm run local:setup` fetches, builds and
links the pinned `clockify-ts-sdk`. Then `npm run local:new -- ../my-addon --request "..."` runs
`--workflow start` in a project whose `node_modules` links to the checkout, so the install step
finds the linked SDK, client and testkit. Do not run `npm install` in that project.
