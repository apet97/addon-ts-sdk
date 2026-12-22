---
name: build-clockify-addon
description: Build a Clockify Marketplace add-on with create-clockify-addon and @apet97/clockify-addon-sdk. Use it to turn an add-on idea into addon.spec.json, generate the project, write handlers, jobs, pages and settings, test offline in the Clockify emulator, check Marketplace readiness and deploy to Node or Cloudflare Workers.
---

# Build a Clockify add-on

`addon.spec.json` declares the add-on. `create-clockify-addon` compiles it into the manifest, the exact scopes, typed handler signatures and a signed offline test. Write the handlers in `src/handlers/` and shared code in `src/lib/`. The generator owns `src/generated/`, `manifest.json` and the copies of this skill, so do not edit them.

## Done means

Before you report, run `npm run format`, then `npm run verify` in the project. The add-on is done only when `npm run verify` passes: `npm test` is only a part of it. When `npm run verify` fails, fix the code and run both again. When you cannot run it, say so in the report.

## Recipes

The recipes are in `node_modules/create-clockify-addon/skill/references/`. Read only the ones for the current task, each with a command of its own: a shell cuts a long answer.

## Start from a shape

Five kinds of add-ons have a working start. `create-clockify-addon <directory> --shape <shape> --request "<text>"` writes the spec, the handlers, the page, the invariants and tests that plant bugs. `npm run verify` passes as it is. When no shape fits the request, start with the workflow below.

- `team-report`: A page that adds up the time of several people for a range of days. Not for one person's own hours, for a check of rules or for a file.
- `threshold-alert`: A message, once, when a total reaches a share of its limit. Not for a page that only shows the total, or for a reminder at a fixed time.
- `bulk-fix`: A person starts one change of many existing records, after a preview. Not for a change that the add-on makes by itself when a record is saved.
- `import`: A person uploads a file once, checks the rows and starts the import. Not for a source that Clockify must follow, such as a calendar (recipe `import-in-step.md`).
- `scheduled-export`: Another tool, such as Excel or payroll, fetches the data again and again. Not when the add-on must push a file to another system (SFTP, a bucket, a mail). Start that without a shape.

The spec holds each question that a request must answer, with `"by": "open"`, its options and what the code does now. `npm run verify` only counts the open ones. `npm run ready` lists them. It refuses until each one has an answer, and so do `npm run deploy` and the approval. Answer them before you call the work done:

1. When the request gives the answer, set `by` to `answered` and quote the request in `reason`.
2. When it does not, you may decide `period.runningTimers`, `period.entryTypes`, `period.rounding`, `records.deletedEntries` and `limits.budget` yourself: take the usual value, set `by` to `defaulted` and write a `reason`.
3. Ask the person who made the request every other question, in one message. Only that person knows whose time counts, who sees it and what is sent. When they tell you to choose, or nobody can answer, record your choice as `defaulted` with a `reason`. Never record a guess as `answered`.

Where an answer is not what the code does now, change the code and `workflow/invariants.ts` too.

## Workflow

When a person must approve the add-on before you write it, follow `request-workflow.md`. It adds a proposal, an approval, the audit and a preview bundle to the steps below.

1. Describe the add-on: who uses it, where Clockify shows it, which events change its data, what it stores and what runs in the background. Pick `runtime` and `store` from `deploy.md`.
2. Write `addon.spec.json`. `spec.md` lists the fields. In the `uses` list of a handler, put each Clockify operation that it calls, by its name in `@apet97/clockify115-sdk`.
3. Generate. For a new project, run `npx -p create-clockify-addon -p @apet97/clockify-addon-sdk -p @apet97/clockify115-sdk create-clockify-addon ./my-addon --spec ./addon.spec.json`, then `npm install` in `my-addon`. In a project, run `npm run regenerate`, then `npm run doctor`, and `npm install` if `package.json` changed.
4. Write each new handler file. Its stub shows how to call each operation in `uses` on `ctx.clockify`, or the helper of the SDK to use instead. Recipes: `webhook-handler.md`, `scheduled-job.md`, `setting.md`, `link-page.md`, `ui-block.md`, `background-job.md`. For a copy of the time entries, `projection.md`. For mail, chat or another service, `outside-service.md`. For totals by day, week or month, `local-time.md`. To end a running timer, `stop-timer.md`. For names, managers and people who left, `people.md`. For a source outside Clockify that changes, `import-in-step.md`. For a value that people change too, such as a rate, `own-values.md`.
5. Test offline: `npm test` runs the signed tests against the emulator in seconds. For each view and action, fill in its test in `tests/routes.test.ts`: seed the workspace with `twin.user`, call the route with a signed token with `twin.call`, and check the reply and the workspace, including the success path. Recipe: `offline-test.md`.
6. Finish: run `npm run format`, then `npm run verify`. It fails while a handler that calls Clockify, or a webhook, job, action, view, link or projection, is still the generated stub. It prints `warning E_PLANTED_BUG` for each planted bug that no test notices: write the check that the message names. `npm run ready` tries every bug. Do not change the generated scripts: `npm run spec:check` fails on a changed one.
7. Check readiness with `npm run ready`. Recipe: `readiness.md`.
8. Deploy to Node or Workers. Recipe: `deploy.md`.

## Commands

- `npm run dev`: Rerun the signed offline test on each change.
- `npm run start`: Start the add-on. It needs the variables in `deploy.md`.
- `npm run typecheck`: Type-check the project.
- `npm run spec:check`: Check that the spec, handlers and generated files agree. When an older generator wrote a file, run `npm run regenerate`.
- `npm run doctor`: Check the spec and list missing or unused handler files.
- `npm run ready`: Check Marketplace readiness, with the add-on running in the emulator.
- `npm run studio`: Serve the add-on, its pages and the emulator at a local URL, with state, logs and checks.
- `npm run regenerate`: Rebuild the generated files and add missing handler files. A `kept` line names a file that you edited and that the generator now writes differently.
- `npm run lint`: Run ESLint.
- `npm run format`: Format every file with Prettier.
- `npm run format:check`: Check the format. When it fails, run `npm run format`.
- `npm run planted`: Plant each bug in a copy of the project, run the tests on it, and warn when no test notices.
- `npm run test`: Run the tests in `tests/`.
- `npm run verify:fast`: Type-check and check the generated files. It lists an unwritten handler as `pending`. The Claude Stop hook runs `format`, this and `lint`.
- `npm run verify`: Run all checks and tests. Its last step is `planted`, for at most 60 s.

`node_modules/create-clockify-addon/README.md` lists the refusal codes. `npx create-clockify-addon --help` lists the commands and options. The recipes `spec.md` and `spec-parts.md` list the spec fields.

## Limits

- Offline checks run against the emulator. It answers from recordings of a trial workspace, and with HTTP 501 where it has none. It cannot prove a permission, a plan limit or a rate limit on a real account.
- Only a live developer workspace shows the installation from the public manifest URL, the pages in the real Clockify frame, real webhook deliveries and retries, and the Developer Portal fields.
- A handler gets only the operations in its `uses` list. An operation without evidence of add-on token access needs `acceptUnverifiedOperations`.
- `lifecycle.installed` and `lifecycle.deleted` cannot call Clockify. Set up the workspace in a job: `installation-job.md`.
