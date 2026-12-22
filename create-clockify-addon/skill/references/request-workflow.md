# Take a request to a verified add-on

Use this workflow when someone describes an add-on in plain language. It turns the request into a spec, invariants and a plan of API effects for a person to approve. Then it generates, completes, verifies, audits and packages the add-on. Each step is one command. `create-clockify-addon <dir> --workflow run` runs the steps in order, stops at the first step that is not done and prints the next command. Add `--json` to any step for a machine-readable report. No step contacts Clockify or deploys.

| Step | Command | Done when |
| --- | --- | --- |
| start | `create-clockify-addon <dir> --workflow start --request "<text>"` (or `--request @file`) | `workflow/request.md` holds the request word for word, with a starter `addon.spec.json` and `workflow/invariants.ts`. You read the list of shapes that it prints, and started from the one that fits, or without one. |
| propose | `create-clockify-addon <dir> --workflow propose` | `workflow/PROPOSAL.md` shows the request, the open questions with their answers, the spec, the plan of API effects, the invariants and the risks. No question is open, and nothing is found that a later step refuses. After an approval it also lists what changed since then. |
| approve | The reviewer runs `create-clockify-addon <dir> --workflow approve --by "<reviewer>"` in their own terminal | `workflow/approval.json` binds the reviewer to the digest of the request, spec, invariants and proposal, with `mode: "attended"` after they typed the one-time code it showed. |
| generate | `create-clockify-addon <dir> --workflow generate`, then `npm install` | The project, `manifest.json`, the handler stubs and `tests/invariants.test.ts` exist. |
| complete | Write the handlers it lists | No handler that calls Clockify, or handles a webhook, job, action, view, link or projection, is still the generated stub. |
| verify | `create-clockify-addon <dir> --workflow verify` | `package.json` keeps the generated verify scripts, `npm run verify` passes (types, spec, scope declarations, lint, format and the project's tests), a test notices each planted bug, the approved `workflow/invariants.ts` holds against the twin with faults when the workflow runs it itself, and the local host installs, opens and screenshots each page, uninstalls and finds no data left, offline. The `twin` check fails when the twin refused a request of the add-on with 501. |
| audit | `create-clockify-addon <dir> --workflow audit` | The readiness audit (`--ready`) has no failed check, including the static scope check and the project's invariants. Its `approval` check warns when the approval was recorded unattended. |
| preview | `create-clockify-addon <dir> --workflow preview --dry-run` | Verify and the audit have passed for the approved files and the current code; `dist/preview` holds the bundle and `preview.json` with the exact deploy commands; the dry run started the bundle offline and it served the generated manifest. |

## 1. Write the spec

Read `spec.md`. Map each sentence of the request to the spec:

| Question | Spec field |
| --- | --- |
| Who sees the result? | A component and its `accessLevel` |
| Which Clockify changes feed it? | Webhook `events`: every event that reports the change. `propose` names the ones that are missing. Leave `mode` out, and let the handler read the record again. |
| Does it need many time entries often? | `projections` keeps a copy of them. See `projection.md`. |
| What does it store besides? | `migrations`. Give each table a `workspace_id` column, so that uninstall removes the rows, and choose the rows of each query by it: one database holds the rows of every workspace (`E_ROWS_UNSCOPED`). |
| What does an admin set? | `settings` |
| What runs in the background? | `jobs` |
| What must the add-on do in Clockify when it is installed? | A job, named in `start` of `lifecycle.installed` |
| Does it say where the add-on runs? | `runtime` and `store`: `worker` with `d1` for Cloudflare, `node` with `sqlite` or `postgres` for a server |
| Does it name another service, such as mail, chat or a calendar? | `outside`, with what the add-on sends or reads there |

In the `uses` list of each handler, put exactly the Clockify operations that it calls, by their names in `@apet97/clockify115-sdk/operations`. Set `description`. Set `key` to the Developer Portal key when you know it. Every operation in `uses` becomes a scope, so build the smallest add-on that meets the request.

## 2. Write the invariants

Put one rule for each promise in the request into `workflow/invariants.ts`, and the steps that people take. Read `invariants.md` first.

## 3. Answer the open questions

Run `--workflow propose` as soon as the spec names its operations. It prints the questions that the request leaves open. Read `open-questions.md`: it says which of them you may answer yourself, and how to record an answer.

## 4. Propose, then stop for approval

Run `--workflow propose` again. It formats the invariants, checks the spec and writes `workflow/PROPOSAL.md`. The plan of API effects lists each operation with its request, its effect (read, create, update, delete or action), its retry safety from the behaviour model with the evidence label, and the scope it needs. An operation that names no record, such as the stop of a timer, says so in place of a retry safety. The risks list each operation that deletes or overwrites a record, with who can start it, each write that a retry could apply twice, each operation without evidence of add-on access, and the fields that need a higher plan than `minimalSubscriptionPlan`, such as `billable: true` on FREE. When the add-on sends such a field, raise the plan. Fix what the risks show, then propose again.

`propose` refuses with `E_WORKFLOW_FINDINGS` what a later step would refuse: an operation above the lowest plan, a webhook or job that adds or changes other people's time on FREE, memory storage, the placeholder key, a migration that fails, a type error or a wrong option in the invariants, and a step that calls an action, view, page, webhook or setting that the spec does not have. It lists every finding with its advice and writes no proposal. Correct all of them, then propose again. `approve` checks the files again. `propose` also runs `setup()` of the invariants in each seeded world, up to the point where it needs the add-on. It runs no step and no rule, because no handler exists yet. The invariants can import packages, types and `src/generated/*`, also before `generate` runs. Put all other code into `workflow/invariants.ts` itself: the approval covers no other file. Set `CLOCKIFY_TEST_POSTGRES_URL` for a PostgreSQL add-on, or its migrations do not run here.

Then stop. Show `workflow/PROPOSAL.md` to the person. Ask them to run `create-clockify-addon <dir> --workflow approve --by "<their name>"` in their own terminal. The command shows the proposal digest and the questions that were not asked, and asks for a one-time code. It refuses without an interactive terminal. It also refuses when an agent or CI variable is set, such as `CLAUDECODE`, `CODEX_SANDBOX`, `OPENCODE`, `AI_AGENT` or `CI`. An agent never approves its own proposal.

`--unattended` records an approval without a person and marks it `mode: "unattended"`. Use it only when the person explicitly tells you to record their approval for them. Say so in your report. The audit warns about an unattended approval, and the preview lists it as a blocker.

The terminal check stops an agent that follows these steps from recording a person's approval. It is not a security boundary against a process that fakes a terminal or writes `approval.json` itself. A team that needs proof keeps `approval.json` under review in version control.

The approval covers exactly the reviewed files. If the request, the spec or the invariants change after it, `generate`, `verify`, `audit` and `preview` refuse with `E_WORKFLOW_UNAPPROVED` until the person approves the new proposal.

## 5. Generate and complete

`--workflow generate` runs the generator and adds `tests/invariants.test.ts`. The generator owns `src/generated/`, `manifest.json` and the skill copies. It refuses a directory that holds anything other than `workflow/`, the spec and `node_modules`, so write `src/lib/` after it. Run `npm install` once, unless `node_modules` is a link to an SDK checkout. The step prints the handlers that still hold the generated stub. Write them with the recipes: `webhook-handler.md`, `scheduled-job.md`, `setting.md`, `link-page.md`, `ui-block.md`, `background-job.md`, `outside-service.md` for a service outside Clockify, and `local-time.md` for days, weeks and months in the user's time zone. Put shared code in `src/lib/`. Make each write safe to repeat. Then run `npm run format`.

## 6. Verify, audit and package

Run `--workflow verify`, then `--workflow audit`, then `--workflow preview --dry-run`. When one of them stops, or when an approved add-on changes, read `workflow-verify.md`.
