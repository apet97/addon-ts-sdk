---
name: build-clockify-addon
description: Build a Clockify Marketplace add-on with create-clockify-addon and @apet97/clockify-addon-sdk. Use it to turn an add-on idea into addon.spec.json, generate the project, write handlers, jobs, pages and settings, test offline in the Clockify emulator, check Marketplace readiness and deploy to Node or Cloudflare Workers.
---

# Build a Clockify add-on

`create-clockify-addon` compiles `addon.spec.json` into the manifest, the exact scopes, typed handlers and signed tests. You write `src/handlers/` and `src/lib/`. The generator owns `src/generated/`, `manifest.json` and the copies of this skill, so do not edit them.

## Start here

Generate the project also when the request names exact paths. The `path` of a view (`GET`) or an action (`POST`) is served as it stands, with the JSON and the status that its handler returns. This is a whole `addon.spec.json`:

```json
{
  "specVersion": 2,
  "key": "recipe",
  "name": "Recipe",
  "runtime": "node",
  "store": "sqlite",
  "views": { "tags": { "path": "/api/tags", "uses": ["tags.list"] } },
  "actions": {
    "addTag": {
      "path": "/api/tags",
      "accessLevel": "ADMINS",
      "body": { "name": "string" },
      "uses": ["tags.create"],
      "calledBy": "A script of the team."
    }
  }
}
```

This is a whole handler, `src/handlers/actions.addTag.ts`. The generator writes a stub for each one:

```ts
import { json } from "@apet97/clockify-addon-sdk/define";
import type { ActionHandler } from "../generated/handlers.js";

const handler: ActionHandler<"actions.addTag"> = async (ctx) => {
  const { id, name } = await ctx.clockify.tags.create({
    body: { name: ctx.body.name },
  });
  return json({ id, name }, 201);
};
export default handler;
```

`npx --no-install create-clockify-addon ./my-addon --spec ./addon.spec.json` writes the project. It needs no network when you run it in the folder whose `node_modules` holds `create-clockify-addon`, or below it. Elsewhere, `npx` asks npm.

Do not write the server by hand. It must then check the signature and the claims of each token, keep and encrypt the installation tokens, delete the data at uninstall, and handle rate limits, every page of a list and repeated events. `npm run verify` checks only a generated project.

## Done means

The add-on is done only when `npm run verify` passes, also when it seems to work. Before you report, run `npm run format`, then `npm run verify`. Repair its first error and run both again. If it still fails, say so first.

## Recipes

They are in `node_modules/create-clockify-addon/skill/references/`. Read only the ones for the task, each with a command of its own: a shell cuts a long answer.

## Start from a shape

`create-clockify-addon <directory> --shape <shape> --request "<text>"` writes a working add-on of one kind: the spec, handlers, page, invariants and tests that plant bugs. When no shape fits, or the request names its own paths, start with the workflow below.

- `team-report`: A page that adds up the time of several people for a range of days. Not for one person's own hours, for a check of rules or for a file.
- `threshold-alert`: A message, once, when a total reaches a share of its limit. Not for a page that only shows the total, or for a reminder at a fixed time.
- `bulk-fix`: A person starts one change of many existing records, after a preview. Not for a change that the add-on makes by itself when a record is saved.
- `import`: A person uploads a file once, checks the rows and starts the import. Not for a source that Clockify must follow, such as a calendar (recipe `import-in-step.md`).
- `scheduled-export`: Another tool, such as Excel or payroll, fetches the data again and again. Not when the add-on must push a file to another system (SFTP, a bucket, a mail). Start that without a shape.

The spec of a shape holds each question that a request must answer, as `"by": "open"`. `npm run ready` and `npm run deploy` refuse until each has an answer: `open-questions.md`. Where an answer is not what the code does now, change the code and `workflow/invariants.ts` too.

## Workflow

When a person must approve the add-on before you write it, follow `request-workflow.md`.

1. Describe the add-on: who uses it, where Clockify shows it, which events change its data, what it stores and what runs in the background. Pick `runtime` and `store` from `deploy.md`.
2. Write `addon.spec.json`. `spec.md` and `spec-parts.md` list the fields. A view or an action needs no component: declare one only when you write its page. List each Clockify operation that a handler calls in its `uses`, by its name in `@apet97/clockify115-sdk`. Declare each other service in `outside`. A handler calls it with `ctx.outside`, not with `fetch`: `outside-service.md`.
3. Generate, as above. Without the packages, run `npx -p create-clockify-addon@2 -p @apet97/clockify-addon-sdk -p @apet97/clockify115-sdk create-clockify-addon ./my-addon --spec ./addon.spec.json`, then `npm install` in `my-addon`. Until version 2 is on npm, run `npm run local:new` in `apet97/addon-ts-sdk` instead. After a change of the spec, run `npm run regenerate`.
4. Write each new handler file. Its stub shows how to call each operation in `uses`, or a helper. Requests, errors and approved time: `view-action.md`. Others: `webhook-handler.md`, `scheduled-job.md`, `setting.md`, `link-page.md`, `ui-block.md`, `background-job.md`. For a copy of the time entries, `projection.md`. When another service calls the add-on, `incoming-call.md`. For totals by day, week or month, `local-time.md`. To stop a timer, `stop-timer.md`. For names, managers and people who left, `people.md`. For a source outside Clockify that changes, `import-in-step.md`. For a value that people change too, `own-values.md`. Keep data in `ctx.storage` or `ctx.db`, not a file.
5. Test offline with `npm test`. For each view and action, fill in its test in `tests/routes.test.ts`: seed the workspace with `twin.user`, call the route with `twin.call`, and check the reply and the workspace. Then run `npm run answers`, and correct each wrong answer in `tests/answers.test.ts.snapshot` in the code. Recipe: `offline-test.md`.
6. Finish: run `npm run format`, then `npm run verify`. It fails for a handler that is still the generated stub, and for a planted bug that no test notices: do what the message says. Do not change the generated scripts.
7. Check readiness with `npm run ready`, which tries every bug: `readiness.md`. Deploy to Node or Workers: `deploy.md`.

## Commands

- `npm run start`: Start the add-on. It needs the variables in `deploy.md`.
- `npm run spec:check`: Check that the spec, handlers and generated files agree.
- `npm run doctor`: Check the spec and list missing or unused handler files.
- `npm run studio`: Serve the add-on and the emulator at a local URL, with state, logs and checks.
- `npm run regenerate`: Rebuild the generated files and add missing handlers. A `kept` line names a file that you edited and that the generator now writes differently.
- `npm run verify:fast`: Type-check and check the generated files. It lists an unwritten handler as `pending`. The Claude Stop hook runs `format`, this and `lint`.
- `npm run verify`: Run all checks and tests. Its last step is `planted`, for at most 60 s.

`grep <code> node_modules/create-clockify-addon/README.md` explains a refusal code. `npx create-clockify-addon --help` lists the commands.

## Limits

- The emulator answers from recordings of a trial workspace, and with HTTP 501 where it has none. It cannot prove a permission, a plan limit or a rate limit.
- Only a live developer workspace shows the installation, the pages in the real Clockify frame and real webhook deliveries.
- A handler gets only the operations in its `uses` list. An operation without evidence of add-on token access needs `acceptUnverifiedOperations`.
- `lifecycle.installed` and `lifecycle.deleted` cannot call Clockify. Set up the workspace in a job: `installation-job.md`.
