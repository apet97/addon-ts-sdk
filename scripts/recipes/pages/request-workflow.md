# Take a request to a verified add-on

Use this workflow when a person describes an add-on in plain language. It makes a spec, invariants and a plan of API effects, and a person approves them. Then it generates, completes, verifies, audits and packages the add-on. No step contacts Clockify or deploys.

Each step is `create-clockify-addon <dir> --workflow <step>`. `--workflow run` does the steps in order. It stops at the first step that is not done and prints the next command. Add `--json` to a step for a report that a tool reads.

## 1. Write the spec

Run `create-clockify-addon <dir> --workflow start --request "<text>"` (or `--request @file`). It writes the request word for word to `workflow/request.md`, with a starter `addon.spec.json` and `workflow/invariants.ts`. It prints the shapes. Start from the one that fits, or without one.

Read `spec.md`. Map each sentence of the request to the spec:

| Question                                                       | Spec field                                                                                                                                                                                          |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Who sees the result?                                           | A component and its `accessLevel`                                                                                                                                                                   |
| Which Clockify changes feed it?                                | Webhook `events`: every event that reports the change. `propose` names the missing ones. Leave `mode` out, and let the handler read the record again.                                               |
| Does it need many time entries often?                          | `projections` keeps a copy of them: `projection.md`                                                                                                                                                 |
| What else does it store?                                       | `migrations`. Give each table a `workspace_id` column, so that uninstall removes the rows. Select the rows of each query by it: one database holds the rows of every workspace (`E_ROWS_UNSCOPED`). |
| What does an admin set?                                        | `settings`                                                                                                                                                                                          |
| What runs in the background?                                   | `jobs`                                                                                                                                                                                              |
| What must it do in Clockify at installation?                   | A job, named in `start` of `lifecycle.installed`                                                                                                                                                    |
| Where does it run?                                             | `runtime` and `store`: `worker` with `d1` for Cloudflare, `node` with `sqlite` or `postgres` for a server                                                                                           |
| Does it use a mail service, chat or calendar?                  | `outside`, with what the add-on sends or reads there                                                                                                                                                |
| Must another system call it, such as a CRM or a Slack command? | `links` with `feed` and `submit`: `incoming-call.md`                                                                                                                                                |

In the `uses` list of each handler, put exactly the Clockify operations that it calls, by their names in `@apet97/clockify115-sdk/operations`. Each of them becomes a scope, so build the smallest add-on that meets the request. Set `description`, and `key` when you know the Developer Portal key.

### What no add-on can do

`propose` cannot see that a part of the request is impossible: it checks only what the spec says. When the request needs one of these, say so and agree on the offer before you write the spec.

| The request needs                                      | Why not                                                         | Offer                                                                                                     |
| ------------------------------------------------------ | --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| To lock a month or to change another workspace setting | No operation writes the settings                                | Remind an admin to do it                                                                                  |
| Who changed or deleted a record                        | The audit log refuses add-ons                                   | Keep each version of the record from the webhooks, without a name                                         |
| Where a person was                                     | A time entry of the API has no location                         | None                                                                                                      |
| A sign-in at Google, Microsoft or Xero (OAuth)         | No route of the kit takes the person back from the sign-in page | A token that an admin pastes (`outside-service.md`), or the calendar address of the service               |
| A photo, a PDF or an Excel file from a person          | `file()` reads text                                             | A CSV file. A person attaches the receipt in Clockify                                                     |
| A new custom field, webhook or workspace               | Clockify refuses the operation to add-ons                       | An admin makes the custom field, and `customFields.listForWorkspace` finds it. Webhooks stand in the spec |

## 2. Write the invariants

In `workflow/invariants.ts`, put one rule for each promise of the request, and the steps that people take. Read `invariants.md` first.

## 3. Answer the open questions

Run `--workflow propose` as soon as the spec names its operations. It prints the questions that the request leaves open. `open-questions.md` says which of them you may answer yourself, and how to record an answer.

## 4. Propose, then stop for approval

Run `--workflow propose` again. It formats the invariants, checks the spec and writes `workflow/PROPOSAL.md`: the request, the questions with their answers, the spec, the plan of API effects, the invariants and the risks. The plan gives each operation its request, effect (read, create, update, delete or action), retry safety from the behaviour model with the evidence label, and scope. An operation that names no record, such as a timer stop, says so in place of a retry safety. The risks list:

- each operation that deletes or overwrites a record, with who can start it
- each write that a retry could apply twice
- each operation without evidence of add-on access
- each field that needs a higher plan than `minimalSubscriptionPlan`, such as `billable: true` on FREE: when the add-on sends it, raise the plan

Fix what the risks show, then propose again.

`propose` refuses with `E_WORKFLOW_FINDINGS` what a later step refuses:

- an operation above the lowest plan
- a webhook or job that adds or changes the time of other people on FREE
- memory storage, or the placeholder key
- a migration that fails
- a type error or a wrong option in the invariants
- a step that calls an action, view, page, webhook or setting that the spec does not have

It lists each finding with its advice and writes no proposal. Correct all of them, then propose again. `approve` checks the files again.

`propose` also runs `setup()` of the invariants in each seeded world, up to the point where it needs the add-on. It runs no step and no rule, because no handler exists yet. The invariants can import packages, types and `src/generated/*`, also before `generate`. Put all other code into `workflow/invariants.ts`: the approval covers no other file. For a PostgreSQL add-on, set `CLOCKIFY_TEST_POSTGRES_URL`, or its migrations do not run here.

**Then stop.** Show `workflow/PROPOSAL.md` to the person. Ask them to run `create-clockify-addon <dir> --workflow approve --by "<their name>"` in their own terminal. An agent never approves its own proposal. The command shows the proposal digest and the questions that were not asked, and asks for a one-time code. It refuses without an interactive terminal, or when an agent or CI variable is set (such as `CLAUDECODE`, `CODEX_SANDBOX`, `OPENCODE`, `AI_AGENT` or `CI`). The result, `workflow/approval.json`, binds the reviewer to the digest of the request, spec, invariants and proposal, with `mode: "attended"`.

`--unattended` records an approval without a person, marked `mode: "unattended"`. Use it only when the person tells you to, or when nobody can answer in this run, such as a scheduled one. Say so in your report. The audit warns about it, and the preview lists it as a blocker.

The terminal check is not a security boundary against a process that fakes a terminal or writes `approval.json`. A team that needs proof keeps `approval.json` under review in version control.

The approval covers exactly the reviewed files. After a change of the request, spec or invariants, `generate`, `verify`, `audit` and `preview` refuse with `E_WORKFLOW_UNAPPROVED` until the person approves the new proposal. `npm test` runs the invariants without an approval: correct them with it, and propose once, when they hold.

## 5. Generate and complete

Run `--workflow generate`, then `npm install` (not when `node_modules` links to an SDK checkout). `generate` also adds `tests/invariants.test.ts`. The generator owns `src/generated/`, `manifest.json` and the skill copies. It refuses a directory that holds more than `workflow/`, the spec and `node_modules`, so write `src/lib/` after it.

The step lists the handlers that still hold the generated stub. Write each one that calls Clockify or handles a webhook, job, action, view, link or projection. Recipes: `webhook-handler.md`, `scheduled-job.md`, `setting.md`, `link-page.md`, `ui-block.md`, `background-job.md`. For a service outside Clockify, `outside-service.md`. For days, weeks and months in the time zone of the user, `local-time.md`. Put shared code in `src/lib/`. Make each write safe to repeat. Then run `npm run format`.

## 6. Verify, audit and package

Run `--workflow verify`, then `--workflow audit`, then `--workflow preview --dry-run`. When one of them stops, or when an approved add-on changes, read `workflow-verify.md`.
