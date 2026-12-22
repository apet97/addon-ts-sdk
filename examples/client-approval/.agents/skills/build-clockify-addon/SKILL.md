---
name: build-clockify-addon
description: Build a Clockify Marketplace add-on with create-clockify-addon and @apet97/clockify-addon-sdk. Use it to turn an add-on idea into addon.spec.json, generate the project, write handlers, jobs, pages and settings, test offline in the Clockify emulator, check Marketplace readiness and deploy to Node or Cloudflare Workers.
---

# Build a Clockify add-on

`addon.spec.json` declares the add-on. `create-clockify-addon` compiles it into the manifest, the exact scopes, typed handler signatures and a signed offline test. Write the handlers in `src/handlers/` and shared code in `src/lib/`. The generator owns `src/generated/`, `manifest.json` and the copies of this skill, so do not edit them.

The recipes are in the installed creator package, in `node_modules/create-clockify-addon/skill/references/`. Read only the recipe for the current task.

## Start from a shape

Five kinds of add-ons have a working start. `create-clockify-addon <directory> --shape <shape> --request "<text>"` writes the spec, the handlers, the page, the invariants and tests that plant bugs. `npm run verify` passes as it is. When no row fits the request, start with the workflow below.

| Shape              | Take it for                                                               | Do not take it                                                                                               |
| ------------------ | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `team-report`      | A page that adds up the time of several people for a range of days.       | Not for one person's own hours, for a check of rules or for a file.                                          |
| `threshold-alert`  | A message, once, when a total reaches a share of its limit.               | Not for a page that only shows the total, or for a reminder at a fixed time.                                 |
| `bulk-fix`         | A person starts one change of many existing records, after a preview.     | Not for a change that the add-on makes by itself when a record is saved.                                     |
| `import`           | A person uploads a file once, checks the rows and starts the import.      | Not for a source that Clockify must follow, such as a calendar (recipe `import-in-step.md`).                 |
| `scheduled-export` | Another tool, such as Excel or payroll, fetches the data again and again. | Not when the add-on must push a file to another system (SFTP, a bucket, a mail). Start that without a shape. |

The spec holds each question that a request must answer, with `"by": "open"`, its options and what the code does now. `npm run verify` only counts them. `npm run ready`, `npm run deploy` and the approval refuse until each one has an answer. Answer them before you call the work done:

1. When the request gives the answer, set `by` to `answered` and write the words of the request as the `reason`.
2. When it does not, you may decide `period.runningTimers`, `period.entryTypes`, `period.rounding`, `records.deletedEntries` and `limits.budget` yourself: take the usual value, set `by` to `defaulted` and write a `reason`.
3. Ask the person who made the request every other question, in one message. The answers decide whose time counts, who sees it and what is sent, and only that person knows them. When they tell you to choose, or nobody can answer, record your choice as `defaulted` with a `reason`. Never record a guess as `answered`.

Where an answer is not what the code does now, change the code and `workflow/invariants.ts` too. `npm run ready` lists the open questions, each with its field and values.

## Workflow

For a plain-language request that a person must approve, follow `request-workflow.md`. It adds to the steps below a reviewed proposal (spec, invariants and plan of API effects), an approval, verification in the twin and the local host, the audit and a preview bundle. `create-clockify-addon <dir> --workflow run` reports where it stopped.

1. Describe the add-on: who uses it, where Clockify shows it, which events change its data, what it stores and what runs in the background. Pick `runtime` and `store` from `deploy.md`.
2. Write `addon.spec.json`. `spec.md` lists each field. In the `uses` list of a handler, put each Clockify operation that it calls, by its name in `@apet97/clockify115-sdk`.
3. Generate. For a new project, run `npx -p create-clockify-addon -p @apet97/clockify-addon-sdk -p @apet97/clockify115-sdk create-clockify-addon ./my-addon --spec ./addon.spec.json`, then `npm install` in `my-addon`. In a project, run `npm run regenerate`, then `npm run doctor`, and `npm install` if `package.json` changed.
4. Write each new handler file. Its stub lists how to call each operation in `uses` on `ctx.clockify`, and the helper to use instead where the SDK has one. Recipes: `webhook-handler.md`, `scheduled-job.md`, `setting.md`, `link-page.md`, `ui-block.md`, `background-job.md`. For a copy of the workspace's time entries, `projection.md`. For a service outside Clockify, such as mail or chat, `outside-service.md`. For totals by day, week or month in the user's time zone, `local-time.md`. To end a running timer, `stop-timer.md`. For managers, people who left and names, `people.md`. For a source outside Clockify that changes, `import-in-step.md`.
5. Test offline: `npm test` runs the signed tests against the emulator in seconds. For each view and action, fill in its test in `tests/routes.test.ts`: seed the workspace with `twin.user`, call the route with a signed token with `twin.call`, and check the reply and the workspace, including the success path. `npm run dev` and `npm run studio` help too. Recipe: `offline-test.md`.
6. Finish: run `npm run format`, then `npm run verify`. The add-on is done only when `npm run verify` passes. It fails while a handler that calls Clockify, or a webhook, job, action, view, link or projection, is still the generated stub. When it fails, fix the code. It prints `warning E_PLANTED_BUG` for each planted bug that no test notices: write the check that the message names. It stops trying bugs after 60 s; `npm run ready` tries all. Do not change the generated scripts: `npm run spec:check` fails on a changed one.
7. Check readiness with `npm run ready`. Recipe: `readiness.md`.
8. Deploy to Node or Workers. Recipe: `deploy.md`.

## Commands

| Command                | Purpose                                                                                                                                                                                                                                                 |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run dev`          | Rerun the signed offline test on each change.                                                                                                                                                                                                           |
| `npm run start`        | Start the add-on. It needs the variables in `deploy.md`.                                                                                                                                                                                                |
| `npm run typecheck`    | Type-check the project.                                                                                                                                                                                                                                 |
| `npm run spec:check`   | Check that the spec, handlers and generated files agree. A file that an older generator wrote fails; run `npm run regenerate`. Read-only.                                                                                                               |
| `npm run doctor`       | Check the spec and list missing or unused handler files. Read-only.                                                                                                                                                                                     |
| `npm run ready`        | Check Marketplace readiness, with the add-on running in the emulator.                                                                                                                                                                                   |
| `npm run studio`       | Serve the add-on, its pages and the emulator at a local URL, with state, logs and checks.                                                                                                                                                               |
| `npm run regenerate`   | Rebuild `src/generated/`, `manifest.json` and the skill, replace each file that an older generator wrote and you did not edit, and add missing handler files. A `kept` line names a file that you edited and that the generator now writes differently. |
| `npm run lint`         | Run ESLint.                                                                                                                                                                                                                                             |
| `npm run format`       | Format every file with Prettier. The Claude Stop hook runs it first.                                                                                                                                                                                    |
| `npm run format:check` | Check the format with Prettier. When it fails, run `npm run format`.                                                                                                                                                                                    |
| `npm run planted`      | Plant bugs in copies of the project, run the tests on each copy, and warn for each bug that no test notices. It tries every bug.                                                                                                                        |
| `npm run test`         | Run the tests in `tests/`.                                                                                                                                                                                                                              |
| `npm run verify:fast`  | Type-check and check the generated files. It lists an unwritten handler as `pending`. The Claude Stop hook runs it, then `npm run lint`.                                                                                                                |
| `npm run verify`       | Run all checks and the signed offline test. It fails while a handler with work to do is still the generated stub. Its last step is `planted`.                                                                                                           |

Every command and refusal code is in `node_modules/create-clockify-addon/README.md`.

## Limits

- Offline checks run against the emulator. It answers from responses recorded on a trial workspace and answers other requests with HTTP 501. It cannot prove a permission, a plan limit or a rate limit on a real account.
- Only a live developer workspace shows the installation from the public manifest URL, the pages in the real Clockify frame, real webhook deliveries and retries, and the Developer Portal fields.
- A handler gets only the operations in its `uses` list. An operation without evidence of add-on token access needs `acceptUnverifiedOperations`.
- `lifecycle.deleted` runs after the SDK removes the installation, so it cannot call Clockify.
- Clockify refuses the new installation token until the add-on has answered the installation, so `lifecycle.installed` cannot call Clockify. Set up the workspace in a job and start it with `"installed": { "start": "<job>" }` (`background-job.md`).
