# From a request to a verified add-on

This workflow takes a feature request in plain language to an add-on that passes its invariants, the
local host and the readiness audit, with a preview bundle. A person approves what will be built before
any code exists. An agent reads
[`request-workflow.md`](../../create-clockify-addon/skill/references/request-workflow.md) instead.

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

`npx create-clockify-addon ./my-addon --workflow run` does each step that a command can do. It stops at
the first one that is not done and says what to do next. It never approves or deploys. Add `--json` to a
step for a report that a tool reads. From npm, `propose` needs [more packages](../quick-start.md) before
there is a project.

## The open questions

"Show managers who logged under their expected hours last week" has more than one valid reading, and an
add-on built on the wrong one passes its own tests. So the proposal asks, for this request:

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
`records.deletedEntries` or `delivery.lostAnswer`. These questions ask what happens later, or what a
word means:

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

Each question shows fixed example data and what each option does to it. The spec raises most questions.
Some also need a word of the request, so that a request about hours gets no question about money. No
word answers or removes a question. The words are English: the proposal lists under "Not asked" the
questions that only lack the word, and `propose` and `approve` print them.

A number field of the settings form raises `settings.zero`: Clockify stores an emptied field as 0, so
the proposal asks what 0 does. A request that names Cloudflare, Node.js, PostgreSQL or SQLite raises
`hosting.platform` when the spec has another `runtime` or `store`. The creator then refuses a spec that
does not have the recorded answer.

Write each answer in `decisions` of `addon.spec.json`, with `by: "answered"` when the requester gave it,
or `by: "defaulted"` and a `reason` when the author chose it. The proposal says which. An entry with
`by: "open"` says what the code does while nobody has decided: `approve`, `--ready` and `--deploy`
refuse it. `approve` refuses with `E_WORKFLOW_UNDECIDED` until each question has an entry. The code
reads the choices from `src/generated/decisions.ts`.

## What `propose` refuses

A correction after the approval needs a second approval. So `propose` first checks what a later step
would refuse without generated code, and writes no proposal when it finds something
(`E_WORKFLOW_FINDINGS`). The [creator README](../../create-clockify-addon/README.md#request-workflow)
lists the findings.

## What the reviewer approves

`propose` writes `workflow/PROPOSAL.md` from the request, the spec and the invariants. It shows:

- the request, word for word
- the [open questions](#the-open-questions), each with an example and its answer
- the add-on: pages and who can open them, each route with its method, path and access level (also one
  that only starts a job), webhooks and their events, jobs, lifecycle hooks, stored tables and scopes
- each setting with its default, description and who can change it
- the plan of API effects: each Clockify operation with its request, read or write, scope and retry
  safety, each claim with its evidence label from `@apet97/clockify115-sdk/behavior`
- the invariants, the steps that exercise them and the faults between steps
- risks: each operation that deletes or overwrites a record, with who can start it; writes that a retry
  could apply twice; operations without evidence of add-on access; fields that need a higher plan than
  the lowest plan of the add-on; tables that uninstall does not empty; a page open to other people than
  the recorded viewers; a missing description or icon
- after an earlier approval, the changes since then: scopes, operations, webhooks, handlers, job states,
  migrations, invariants, decisions and each other field of the spec

The change list compares the files with the copy that `workflow/approval.json` keeps. It also names a
migration that the change needs: for another store, for a dropped job state and for an approved migration
whose statements changed. The digest covers the list, so an old approval does not approve a new proposal.
When the copy is missing, or the record was edited, the proposal says that the changes are unknown and
asks for a full review. The hash of the record finds an edit; it is no signature. When nothing changed,
`propose` prints one line.

The approval records the name of the reviewer and a digest of the request, the spec, the invariants and
the proposal. After a change to one of them, `generate`, `verify`, `audit` and `preview` refuse with
`E_WORKFLOW_UNAPPROVED` until the new proposal is approved. `npm test` runs the invariants without an
approval, so correct them with it and propose once. When an invariant is wrong, change it and
get a new approval. Do not weaken it.

`approve` shows the proposal digest and the questions that were not asked, asks the reviewer to type a
one-time code and records `mode: "attended"`. It refuses with `E_WORKFLOW_APPROVAL` when stdin or stderr
is not an interactive terminal, or when a variable of a coding agent or CI is set (`CLAUDECODE`,
`CLAUDE_CODE_ENTRYPOINT`, `CODEX_SANDBOX`, `CODEX_SANDBOX_NETWORK_DISABLED`, `CODEX_THREAD_ID`,
`OPENCODE`, `AI_AGENT`, `CI`). An agent shows the proposal to a person and waits. It never approves its
own proposal.

`--unattended` (`unattended: true` from code) records an approval without this confirmation, as
`mode: "unattended"`; a record without `mode` counts as unattended too. An agent uses it only when the
person tells it to, or when nobody can answer in this run. `run` says so, the `approval`
check of the audit warns, and the preview lists it as a blocker until a person approves at a terminal.

The terminal check does not authenticate anyone: a process that fakes a terminal or writes
`approval.json` can make an attended record. A team that needs proof keeps `workflow/approval.json`
under review in version control, for example in a signed commit of the reviewer.

## Verification and the preview

`verify` does these steps:

1. It checks that `package.json` still holds the generated scripts that `npm run verify` runs.
2. It runs `npm run verify`: types, spec and scope declarations, lint, format and tests. It ends with
   [planted bugs](../../create-clockify-addon/README.md#planted-bugs): it changes one thing in a copy of
   the project and runs the tests. Alone, `npm run verify` stops this after 60 s, and a bug that no
   test notices fails it. Here it has no time limit, and the bug fails the `planted` check.
3. It runs the approved invariants from a runner of its own, after it checks their hash against the
   approval. It runs seeded random steps against the Clockify twin, with its faults and removal. So an
   edited `tests/invariants.test.ts`, verify script or `.npmrc` cannot hide a broken invariant.
4. It runs the [local host](local-host.md), on macOS with `--offline`: it installs, requests each page,
   delivers each declared webhook, uninstalls and checks that no data remains. It opens no browser: for that, run
   `--host --screenshots <directory>`. In a sandbox where `sandbox-exec` cannot nest, pass
   `--no-offline` (`offline: false` from code). Then, and on other systems, the host refuses only non-loopback fetches.

The `twin` check fails when the twin refused a request of the add-on with 501, because the offline result
says nothing about that operation. A passing verify records `workflow/verified.json`, with the approval
digest and a digest of `package.json`, `src/` and `tests/`. `audit` is the readiness check (`--ready`)
plus an `approval` check. When it passes after a passing verify of the same code, it adds an `audit`
entry to that record.

`preview` builds `dist/preview/`: for Node, one `server.mjs` and a Dockerfile; for Workers, `worker.js`
and a `wrangler.toml`. A Worker preview is a version of the Worker that `wrangler.toml` names, so it uses the secrets and
the database of that Worker. Never replace its `ADDON_KEY`: the stored tokens would become unreadable. The upload command
gives the preview its own `PUBLIC_BASE_URL`, and yours in `wrangler.toml` stays. `preview.json` records the approval digest, the bundle hash, the deploy commands
and each blocker of a real deploy: a placeholder key or D1 database ID, an unattended approval, or code
that has not passed `verify` and then `audit` since the approval. The preview fails (`ok: false`, exit
code 1) until both have passed for the current code. `--dry-run` starts a Node bundle offline with
throwaway settings and checks that it serves the generated manifest. A person decides whether to deploy
it and to install it from `<preview-url>/manifest` in a developer workspace; see
[Deployment and operations](deployment-and-operations.md).

## Examples

[`short-entries`](../../examples/short-entries/workflow/PROPOSAL.md) and
[`long-entry-flag`](../../examples/long-entry-flag/workflow/PROPOSAL.md) went through each step. Their
`workflow/` folders hold the request, the proposal, the approval and the invariants.

Until version 2 is on npm, work from source. Set up a checkout as the
[README](../../README.md#build-your-first-add-on) shows: `npm run local:setup` builds and links the
pinned `clockify-ts-sdk`. Then `npm run local:new -- ../my-addon --request "..."` runs
`--workflow start` in a project whose `node_modules` links to the checkout. Do not run `npm install` in
that project.
