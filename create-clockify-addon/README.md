# create-clockify-addon

Start a Clockify add-on for Node or Cloudflare Workers from a request, a shape or a spec. The project has
typed handlers, the exact scopes, a signed offline test and `npm run verify`.

## Quick start

> Until version 2 is on npm, the `npm create` and `npx` commands on this page fetch 1.3.1, which has
> no `--key`, `--shape`, `--spec`, `--request` or `--workflow`. Build the packages from source as the
> [repository README](https://github.com/apet97/addon-ts-sdk#build-your-first-add-on) shows
> (`npm run local:setup`, then `npm run build`), and start a project with `npm run local:new`.

Say what the add-on should do:

```bash quick-start=request
npm create clockify-addon@latest ./my-addon -- --request "Tag time entries that have no project" --key team-time
```

This writes `workflow/request.md`, a starter `addon.spec.json` and `workflow/invariants.ts`, and prints the
shapes. If a shape fits the request, start from it instead: see the next section. If not, fill in the spec and the
rules, then follow the [request workflow](#request-workflow).

Give the key of your add-on in the Developer Portal in place of `team-time`. Without `--key`, the key comes
from the name of the directory. A directory without `--request`, `--shape` or `--spec` makes nothing: the
command prints the ways to start.

## Start from a shape

A shape is a small working add-on of one kind. Use it when a request asks for that kind:

```bash quick-start=shape
npx -p create-clockify-addon@2 -p @apet97/clockify-addon-sdk -p @apet97/clockify115-sdk create-clockify-addon ./team-hours --shape team-report --request "<what the add-on should do>"
cd team-hours
npm install
npm run verify
```

| Shape              | Take it for                                                               | Do not take it                                                                                               |
| ------------------ | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `team-report`      | A page that adds up the time of several people for a range of days.       | Not for one person's own hours, for a check of rules or for a file.                                          |
| `threshold-alert`  | A message, once, when a total reaches a share of its limit.               | Not for a page that only shows the total, or for a reminder at a fixed time.                                 |
| `bulk-fix`         | A person starts one change of many existing records, after a preview.     | Not for a change that the add-on makes by itself when a record is saved.                                     |
| `import`           | A person uploads a file once, checks the rows and starts the import.      | Not for a source that Clockify must follow, such as a calendar (recipe `import-in-step.md`).                 |
| `scheduled-export` | Another tool, such as Excel or payroll, fetches the data again and again. | Not when the add-on must push a file to another system (SFTP, a bucket, a mail). Start that without a shape. |

The project has the spec, handlers, a page, `workflow/invariants.ts` and `tests/planted.json`, which lists bugs that
the invariants must find. `npm run verify` passes as it is. The spec holds each question that the request must
answer, with `"by": "open"` and what the code does now: known ones in `decisions`, and ones of this kind in
`questions` with their options. `--shape` prints them with the field and the values of each answer, and says which
ones the author may decide and which ones only the requester knows. `npm run ready`, `npm run deploy` and
`--workflow approve` refuse while one is open.

`--workflow start` lists the same rows. Choose the row that fits the request, or start without a shape.

A shape is a spec project, and there is no `--template` option. The runtime and the minimum plan are fields of
`addon.spec.json`: change them there.

## Generate from a spec

Use a v2 spec to keep routes, settings, storage and the operations allowed in each
handler together. The compiler reads the add-on definition API from
`@apet97/clockify-addon-sdk` and the operation and event catalogs from
`@apet97/clockify115-sdk`. Install compatible builds of both beside
`create-clockify-addon`, in the project or in the directory that runs the CLI.
`--request` alone does not need them.

The generator writes some files once and then leaves them to you: `src/index.ts`,
the handler stubs, `tests/twin.ts`, `tests/addon.e2e.test.ts`,
`tests/routes.test.ts`, `AGENTS.md`, `CLAUDE.md`, `llms.txt`, `tsconfig.json`,
`eslint.config.mjs` and `wrangler.toml`. It treats the scripts, dependencies and engines that it
writes to `package.json` in the same way. `clockifyAddon.generated` in
`package.json` records a digest of the generator's text in each one. So a newer
generator knows what you edited, and it knows its own old text again when you undo
an edit:

| The file or entry                                 | `npm run spec:check`                                       | `npm run regenerate`                                           |
| ------------------------------------------------- | ---------------------------------------------------------- | -------------------------------------------------------------- |
| still holds what an older generator wrote         | fails with `E_GENERATED_DRIFT`                             | replaces it                                                    |
| was edited by you, or removed from `package.json` | passes                                                     | keeps it, and prints a `kept` line for each newer version once |
| was edited by you, and is no longer generated     | passes                                                     | keeps it, and prints a `kept` line once                        |
| differs and has no record                         | fails with `E_GENERATED_DRIFT` until the next regeneration | keeps it, and prints a `kept` line each time                   |

When the project has `workflow/invariants.ts`, each generation also writes `tests/invariants.test.ts`, which runs its
rules, unless that test exists.

`npm run regenerate` deletes an unedited file or entry that the generator no longer
writes, except a handler. Until then `npm run spec:check` fails.

A change that Prettier can make, or a change of line endings, is not an edit. A
handler that you wrote gets no `kept` line. To take the newer version of an
edited file, move your file away, run `npm run regenerate` and copy your changes
back. A change of `runtime` or `store` needs this too: `npm run regenerate` then
refuses with `E_SPEC_TARGET` and names each file for the old target that you
edited or that has no record.

The generator owns the scripts that `npm run verify` and the Claude Stop hook
run, except `test`, and the Stop hook in `.claude/settings.json`.
`npm run spec:check` fails with `E_GENERATED_DRIFT` when one of them differs,
and regeneration restores them. It keeps your other scripts and settings, and
it adds each generated line that `.gitignore` or `.prettierignore` lacks.
`npm run spec:check` fails while one of them lacks a line of a newer generator. It
passes when you removed a line that the record has.

`npm run verify` runs `typecheck` and `test` without the scripts that npm adds
before and after them, such as `pretest`. Put each check of your own into `test`. `verify` runs the script
`verify:steps`, which has all these checks, and keeps the result of a run that passed in
`dist/verified.json`. `npm run ready` then does not run the project's rules and the planted bugs again. The
record counts for one day, on the same Node version, and only while every file of the project, the packages of
the add-on kit, the Clockify SDK with its testkit and the last `npm install` are the same. In doubt,
`npm run ready` runs all of it itself. It also does so for the rules while another check needs to see what the
tests do, and for the planted bugs when the time limit of `verify` left some out.

Save this as `addon.spec.json`.

```json quick-start=spec:addon.spec.json
{
  "specVersion": 2,
  "key": "entry-audit",
  "name": "Entry audit",
  "runtime": "node",
  "store": "sqlite",
  "components": {
    "audit": { "type": "sidebar", "uses": ["workspaces.get"] }
  },
  "webhooks": {
    "count": {
      "events": ["NEW_TIME_ENTRY", "TIMER_STOPPED", "TIME_ENTRY_UPDATED"],
      "uses": ["timeEntries.get"]
    }
  },
  "settings": {
    "kind": "hosted",
    "actions": { "backfill": { "start": "backfill" } }
  },
  "jobs": {
    "backfill": { "concurrency": "one-per-workspace", "uses": ["users.list"] }
  }
}
```

```bash quick-start=spec
npx -p create-clockify-addon@2 -p @apet97/clockify-addon-sdk -p @apet97/clockify115-sdk create-clockify-addon ./entry-audit --spec ./addon.spec.json
cd entry-audit
npm install
npm run verify:fast
npm run studio
```

A new project passes `npm run verify:fast`. It prints a `pending` line for each
handler that is still the generated stub and has work to do: a handler that
lists operations in `uses`, a webhook, job, action, view or link, the handlers of
a projection, and a page that shows only its title. The generated page has a form
or a button for each action that a page can call, and nothing for a view.
`npm run verify` fails on those handlers until you write them. A view and an action
work without a page, so remove a page that nobody needs to see.

With no directory argument, `--spec` generates beside the input file. A spec
inside the target directory must be named `addon.spec.json`. The project
copy of `addon.spec.json` points to the installed
`create-clockify-addon/addon.spec.schema.json` for editor completion. Edit that
copy from then on. The manifest defaults to schema `1.6` and plan `FREE`.
`manifest.json` previews the compiled manifest at `https://addon.invalid`.
The running service uses your configured public origin.

### Implement handlers and regenerate

Each declaration creates a matching TypeScript file under `src/handlers/`.
For example, `src/handlers/components.audit.ts` can show the current workspace.
Pages return HTML.

```ts
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import type { ComponentHandler } from "../generated/handlers.js";
import { page } from "../generated/pages.js";

const audit: ComponentHandler<"components.audit"> = async (ctx) => {
  const workspace = await ctx.clockify.workspaces.get();
  return defineComponent({ ...page("components.audit"), body: workspace.name })(
    ctx,
  );
};
export default audit;
```

The generated signature limits `ctx.clockify` to this slot’s `uses` and binds
the workspace ID. Webhooks also get the declared events’ decoded payloads.
Managed settings infer `ctx.settings` from fields in tabs and groups. Pick
`kind: "hosted"` for a signed settings page with its own actions and views.
The SDK persists installations and removes them on deletion. Lifecycle
handlers run after those steps. The deletion hook has no Clockify client.

After you change the spec, run `npm run regenerate`, implement the new handler
files, review the files that `npm run doctor` reports as unused, run
`npm install` if `package.json` changed, then run `npm run format` and
`npm run verify`. The add-on is done only when `npm run verify` passes.
`npm run regenerate`, `npm run typecheck` and `npm test` end with this sentence,
because each of them checks only a part. The generator also prints what is left
to do before it, with the handlers that are still stubs.

| Command               | Behavior                                                                                                                                                                                       |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run regenerate`  | Rebuilds `src/generated/` and `manifest.json`, replaces files of an older generator and creates missing ones. It keeps your edits.                                                             |
| `npm run doctor`      | Validates the spec and reports missing or unused handler files.                                                                                                                                |
| `npm run spec:check`  | Also reports missing, extra, edited or outdated generated files, verify scripts and Stop hook. Both checks are read-only.                                                                      |
| `npm run verify:fast` | Type-checks the project and checks generated files. The Claude Stop hook formats the project, then runs this and ESLint until they pass.                                                       |
| `npm run verify`      | Adds ESLint, Prettier, the project's tests and up to 60 s of `npm run planted`. Fails while a handler with work to do is still the generated stub, and for a planted bug that no test notices. |
| `npm run planted`     | Plants bugs in copies of the project and fails when no test notices one of them. See [Planted bugs](#planted-bugs).                                                                            |
| `npm run format`      | Formats every file with Prettier. Run it when `npm run verify` fails on the format check.                                                                                                      |
| `npm run dev`         | Reruns the offline test on changes using the local Clockify emulator.                                                                                                                          |
| `npm run ready`       | Checks Marketplace readiness. See [Readiness](#readiness).                                                                                                                                     |
| `npm run studio`      | Serves the add-on with page previews, events, state and checks at a local URL. See [Studio](#studio).                                                                                          |
| `npm run deploy`      | Worker projects only: verifies, deploys with Wrangler and checks the deployed `/manifest`. See [Deploy](#deploy).                                                                              |

The generator owns `src/generated/`, `manifest.json` and the
`build-clockify-addon` skill in `.claude/skills` and `.agents/skills`. The skill
takes Claude Code and Codex from an add-on idea through the spec, handlers,
offline tests and readiness to deployment. Its task recipes are in
`node_modules/create-clockify-addon/skill/references`. Keep business logic in
handlers and shared code in `src/lib/`. After a rename, move your edits to the
new handler file and delete the old file.

### Pages, actions and jobs

`page(id)` from `src/generated/pages.js` gives each component and hosted
settings page its title, the default style `/assets/page.css` and the generated
`/assets/actions.js` script. Both come from `pageStyle` and `pageScript` in
`@apet97/clockify-addon-sdk/ui/blocks`, so the page can also use the tables,
lists and forms of that entry. The style follows the Clockify light and dark
themes, and the page CSP still allows only same-origin styles. The script adds
one button for each action that the page declares and that needs no fields,
unless your code names the path of the action, as a form of your own does. Run
`npm run regenerate` after you draw such a form. A button posts to its action
with the viewer's token and shows a readable result:
the job start or its refusal reason, a returned string or `message` field, or
the HTTP error. After a success it draws the page again, so the page handler
shows the new state. The generated page draws a form for each other action.
`--check` reports `E_ACTION_UNREACHABLE` for an action that no page can call. When
only a caller outside the pages uses the action, name that caller in `calledBy`
of the action in the spec. The proposal shows it. `--check` reports `E_FIELD_EMPTY`
for a form field that a person may leave empty when the `body` of its action refuses
an empty one: declare `string?`, or give the field `required: true`. The page does
not send a `readOnly` field at all: use `hidden()` for a value that nobody changes. It reports
`E_DATE_TYPED` for a text field that asks for a day as YYYY-MM-DD: use `date()`. It reports
`E_BODY_UNDECLARED` when the form of an action has a field that the `body` in the
spec does not declare: the kit drops such a field. A form with a `secret` field
needs an action without `body`, because the box that clears the secret cannot be
declared. `parseForm` then checks every field.

`ctx.clockify` in an action has the rights of the person who calls, so Clockify
refuses what that person may not do. Clockify checks nothing that a job does,
because a job has the rights of the add-on, and nothing that a handler writes
into its own tables. There the handler must look at who asks. `--ready` fails
with `actions.access` when a plain member can change what belongs to another
person. When every member may do that, say why in `forOthers` of the action. The
proposal shows the reason.

Nested actions and views use the global paths `/actions/<id>` and `/views/<id>`. Set
`path` when two pages declare the same ID.

An action with `start` has no handler file. The generated handler starts the
named job and returns `{ status: "started", subjectId }` or the refusal.
Declare the operations on the job. `projection.<name>` names the hourly job of
a projection. The signed test checks that the job starts and succeeds.

`"installed": { "start": "<job>" }` in `lifecycle` starts a job at each
installation, also without a handler file. Clockify refuses the new installation
token until the add-on has answered `INSTALLED`, so the hook itself has no
Clockify client. The job waits until the token works. Its subject ID is the job
name, so one run is open at a time when Clockify sends `INSTALLED` again. When a
run fails, the SDK tries again after about 5 minutes and then after pauses that
double, at most once a day, until a run succeeds or the add-on is removed. A run
that returns has finished the set-up, so let the job throw when something is
still missing.

Set `every` to `minute`, `5 minutes`, `10 minutes`, `15 minutes`, `20 minutes`,
`30 minutes`, `hour` or `day` to start a job once per period for each active
installation, with the installation's token. The period counts from the check that
started the last run. A scheduled run uses the job name as its subject ID and is skipped
while the previous run is still running. Node checks for due jobs every five
minutes, and so does the cron trigger in the generated `wrangler.toml` of a
Worker. With a job of every `minute`, both check each minute. The signed test runs each scheduled job and checks
that it succeeds.

Declare a copy of the workspace's time entries in `projections` when the add-on
needs many entries often:

```json
"projections": {
  "entries": {
    "source": "timeEntries",
    "fields": ["projectId"],
    "running": false,
    "changed": { "uses": ["projects.get"] }
  }
}
```

The SDK owns the table, five time-entry webhooks, an hourly reconcile job, the
deletes and the scopes of its own calls. A handler reads the copy with
`projections.entries.rows(ctx, filter)` from `src/generated/projections.js`.
`changed` runs after each delivery and `reconciled` after each complete
reconcile. Their handler files are `src/handlers/projections.<name>.changed.ts`
and `.reconciled.ts`. `tests/projections.test.ts` checks that the copy equals
Clockify's entries after changes, lost webhooks and failed requests. The recipe
is `projection.md` in the skill.

Set `icon` to an SVG file in the project. The add-on serves it at `iconPath`,
by default `/icon.svg`. Each component without its own `iconPath` uses the
add-on icon. Serve other `iconPath` values from your host. If the project does
not have the file yet, the generator copies it from beside the spec.

### Choose a runtime and store

You need Node 24.15 or later to build an add-on: this repository, the creator and every generated project use it. The published packages also run in an application on Node 22.13 or later.

For `npm start`, set
`PUBLIC_BASE_URL` and `CLOCKIFY_PARENT_ORIGIN` to exact HTTPS origins in
the host environment, `.env` on Node, or `.dev.vars` on Workers. With the
parent origin `https://developer.clockify.me`, also set `DEVELOPER_MODE=true`;
startup refuses the flag with any other parent. SQL stores
also need a stable `ADDON_KEY` containing 32 random bytes encoded as base64.
Keep it in a secret store. Offline tests use a fresh key.

| Runtime        | Store      | Configuration                                                                                                                               |
| -------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Node or Worker | `memory`   | Local development only. Jobs, migrations and projections require SQL.                                                                       |
| Node           | `sqlite`   | Set `DATABASE_PATH` to a file. Tests use a temporary in-memory SQLite database.                                                             |
| Node           | `postgres` | Set `DATABASE_URL` for the service. Export `CLOCKIFY_TEST_POSTGRES_URL` for tests to create and drop an isolated schema in a test database. |
| Worker         | `d1`       | `npm run deploy` creates the database and writes its ID over the placeholder in `wrangler.toml`. Miniflare supplies a local `DB` in tests.  |

Deliveries about one record, such as a time entry, run one after another. The
default `reconcile` webhook mode handles changes to an entity. `once` drops a
delivery whose decoded payload was handled before. A spec can use it only for events
that cannot return to an earlier state, such as `NEW_PROJECT`. The generator hashes
the payload with sorted object keys. The SDK scopes the key to the installation,
path and event. For jobs, pick `parallel`, `one-per-job` or `one-per-workspace`,
or supply `initial`, `open`, `moves` and `kinds` for validation by `defineJobStates`.

### Diagnose a refusal

Errors include a code, the affected item and a reason. Leave `scopes` out to
derive the exact sorted set from all handlers. If supplied, it must match.

| Code                                               | What to check                                                                                                                                                                                                                                                                           |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `E_CALL_UNDECLARED`                                | A handler calls an operation that its `uses` does not list. Add the operation to `uses` in `addon.spec.json` and run `npm run regenerate`, or remove the call.                                                                                                                          |
| `E_OPERATION_UNUSED`                               | `uses` lists an operation, and the check finds no call of it. Remove it from `uses`. If the code calls it, write `ctx.clockify.<resource>.<operation>(...)`. In a generated stub, write the handler.                                                                                    |
| `E_SPEC_SCHEMA`, `E_WEBHOOK_EVENT_UNKNOWN`         | Check names, paths, route collisions and events. Only widgets take dimensions. The limits are one sidebar and 20 event subscriptions.                                                                                                                                                   |
| `E_STORE_RUNTIME`, `E_JOBS_MEMORY`, `E_JOB_STATES` | Check the store, state table, job name and concurrency policy.                                                                                                                                                                                                                          |
| `E_OPERATION_UNKNOWN`, `E_OPERATION_UNREACHABLE`   | Choose an operation supported by the installed client and available to add-ons.                                                                                                                                                                                                         |
| `E_OPERATION_UNVERIFIED`, `E_OPTIN_INVALID`        | Only unverified operations qualify for `acceptUnverifiedOperations`.                                                                                                                                                                                                                    |
| `E_AUDIT_BRIDGE`, `E_HANDLER_DELETE_CLOCKIFY`      | Audit operations and Clockify calls from `lifecycle.deleted` are unavailable even with opt-in.                                                                                                                                                                                          |
| `E_HANDLER_INSTALL_CLOCKIFY`                       | `lifecycle.installed` uses Clockify, which refuses the new token until this hook has answered. Start a job: `"installed": { "start": "<job>" }`.                                                                                                                                        |
| `E_WEBHOOK_EVENTS`                                 | Add the events that the message names, or give the reason in the webhook's `without` field. A stopped timer sends only `TIMER_STOPPED`, and only `NEW_TIME_ENTRY` names the second part of a split.                                                                                     |
| `E_WEBHOOK_MODE`                                   | Remove `mode: "once"`. The event can repeat an earlier body for a new change. Read the record again in the handler.                                                                                                                                                                     |
| `E_SCOPE_MISSING`, `E_SCOPE_UNUSED`                | Add the scope required by the named operation or remove the unused scope.                                                                                                                                                                                                               |
| `E_SCOPE_CHECK_UNAVAILABLE`                        | The check cannot read the handlers: `typescript` is missing, or it cannot resolve the kit or the client from `src`. Run `npm install` in the project.                                                                                                                                   |
| `E_CALL_UNFOLLOWED`                                | The check cannot see which resource the code uses. Write it by its name in a direct call of the function, or pass `ctx.clockify`. A type of your own for a place that gets the client must be the type of `ctx.clockify`. A value of type `any` hides the call.                         |
| `E_CALL_DYNAMIC`                                   | A handler picks a Clockify operation by a computed name. Call each operation by its name, so that the check can prove the scopes.                                                                                                                                                       |
| `E_RAW_TIME_WINDOW`                                | Read time entries with the helper the message names. Clockify reads a direct call's `start` and `end` on the caller's clock.                                                                                                                                                            |
| `E_DECISION_CONTRADICTED`                          | The code shows another reading than `decisions` in the spec records. Change the code, or change the decision and get a new approval.                                                                                                                                                    |
| `E_STALE_RESEND`                                   | Give `writeOnce` a `read` that reads the record last, and build the body from what it returns. An update that waits after a 429, or after another call, would overwrite what a person changed meanwhile.                                                                                |
| `E_PARTIAL_UPDATE`                                 | Build the body with the helper that the message names, such as `projectUpdate.body(current, …)`. Clockify resets what the body leaves out. A `// partial-update: <reason>` comment accepts a body that the check misjudges.                                                             |
| `E_FIRST_PAGE`                                     | Read the whole list with `listAll`, or ask for the next pages of a report. Clockify's rows do not say that there are more. A `// first-page: <reason>` comment accepts a list of which one page is enough.                                                                              |
| `E_BARE_WRITE`                                     | Send a new record with `ctx.processRow` and a change with `writeOnce`, in a webhook or a `feed` link from a job that it starts. A job runs again after an error, a sender repeats a failed call, and each is applied. A `// bare-write: <reason>` comment accepts a harmless repeat.    |
| `E_HOURS_FRACTION`                                 | Convert a limit in hours with `hoursToMilliseconds`. A product such as `8.2 * 3600000` is not a whole number. A `// hours-fraction: <reason>` comment accepts a product that is no such limit.                                                                                          |
| `E_ROUNDED_AMOUNT`                                 | Read the money of a detailed report row with `detailedAmount`. Clockify rounds `amount`, so its sum differs from the total.                                                                                                                                                             |
| `E_REPORT_ROW_ID`                                  | Read the ID of a report group from `_id`, and of a detailed or expense row with `detailedRowId`. Clockify sends no `id` there, although the type has one.                                                                                                                               |
| `E_PERSON_STATUS`                                  | Look for the person in `users.list` with `status: "ACTIVE"`. The `status` in the row of a person stays `ACTIVE` after somebody deactivated them. A `// person-status: <reason>` comment accepts a status that is not one of a person.                                                   |
| `E_EXPENSE_UNITS`                                  | Send the `amount` of an expense in major units, `12.5` for 12.50. Clockify takes rates and invoice amounts in minor units, but not this one.                                                                                                                                            |
| `E_RAW_DAY_HOUR`                                   | Find a clock hour with `clockHourIn(day, hour, timeZone)`. The start of a day plus or minus hours is wrong around a clock change.                                                                                                                                                       |
| `E_TIME_TEXT`                                      | Write `Date.parse(text)`. `+text` and `Number(text)` of a time that is text, as `clockHourIn` and `localPeriod` give it, are `NaN`, and each comparison with it is false.                                                                                                               |
| `E_RECORD_UNNAMED`                                 | Stop a timer with `stopTimer`. A direct call names a person and no entry, and Clockify stops whichever timer runs.                                                                                                                                                                      |
| `E_OTHER_STOPPED`                                  | Look for the answer `other-stopped` of `stopTimer`, and tell the person that the timer that they had just started has ended. A `// other-stopped: <reason>` comment accepts a stop where that cannot matter.                                                                            |
| `E_OLDER_TIMERS`                                   | Read `timeEntries.listInProgress` too, and take from it the timers that started before the period. `timeEntriesIn` with `running: true` does not give them. A `// older-timers: <reason>` comment accepts a read where only entries that start in the period matter.                    |
| `E_START_UNREAD`                                   | Read the answer of `ctx.jobs.start`. An open run refuses the start and can be past the data that changed. A `// start-unread: <reason>` comment accepts a start whose work a later run does anyway.                                                                                     |
| `E_RAW_CLOCK`                                      | Read the time from `ctx.now()` and pass it to library code. The tests run the add-on on Clockify's clock, not the process's.                                                                                                                                                            |
| `E_PLANTED_BUG`                                    | Read the answers that the command shows, run it again, then write the check that it names. See [Planted bugs](#planted-bugs).                                                                                                                                                           |
| `E_PLANTED_UNSTABLE`                               | Give the test fixed data. Its answers differ from run to run and hide the effect of the bug.                                                                                                                                                                                            |
| `E_PLANTED_NONE`                                   | No test notices any planted bug. Compare an answer with a value that the test works out itself.                                                                                                                                                                                         |
| `E_PLANTED_TEST`                                   | Run `npm test` and correct this test. If it passes there, it must not read or change the text of `src` (list your own bug in `tests/planted.json`) or need `dist`. Use free ports and own files.                                                                                        |
| `E_PLANTED_TIME`                                   | Run `npm run planted`. `npm run verify` tried no planted bug within its time limit, so it proves nothing about the tests.                                                                                                                                                               |
| `E_PLANTED`                                        | Repair the entry of `tests/planted.json` that the message names, or make the project's tests pass.                                                                                                                                                                                      |
| `E_BODY_UNDECLARED`                                | The action reads a field that its `body` does not declare, or its page has a button that sends no fields. Declare each field of the form. Leave `body` out for a form with a `secret` field.                                                                                            |
| `E_ROWS_CUT`                                       | A table or list without `total` gets only some rows: a `slice`, a query with `LIMIT` or one page of `ctx.storage.list`. Give all rows, give `total`, or show the list in parts with `rowPart`.                                                                                          |
| `E_ROWS_UNSCOPED`                                  | The query takes the rows of every workspace in a table. One database holds the data of all customers, so choose the rows by `workspace_id = ?` too, with `ctx.workspaceId`.                                                                                                             |
| `E_SQL_VALUE`                                      | The query has a value in its text, such as `'${ctx.query.name}'`. The person who enters it can change the query and read the rows of every customer. Write `?` and give the value in the list of parameters. Take the name of a column from a list in your code.                        |
| `E_RAW_CSV`                                        | Return `csv(header, rows)` instead of an answer of the type `text/csv` that your code writes. A spreadsheet runs a text that starts with `=`, `+`, `-` or `@` as a formula, and every member can write one in Clockify. `csv` makes it text.                                            |
| `E_WORKER_GLOBAL`                                  | Workers do not have this global or module of Node, such as `Buffer` or `node:crypto`. Use what the message names, or set `nodejs_compat`.                                                                                                                                               |
| `E_OUTSIDE_UNDECLARED`, `E_OUTSIDE_ADDRESS`        | Declare the service in `outside`, and use `ctx.outside.<id>.fetch()` or a job's `ctx.deliver("<id>", …)`. Keep its address out of the code.                                                                                                                                             |
| `E_OUTSIDE_SENDS`                                  | Say in `outside.<id>.sends` what the add-on sends there. A message or a call with a body is refused without it.                                                                                                                                                                         |
| `E_OUTSIDE_ANSWERS`                                | Give an example of each answer in `outside.<id>.answers`. Without one, no test sees what the add-on does with a real answer.                                                                                                                                                            |
| `E_OUTSIDE_UNUSED`                                 | Use the declared service, or remove it from `outside`.                                                                                                                                                                                                                                  |
| `E_ANSWER_UNREAD`                                  | Give the message to the Slack Web API `readAnswer`. Slack answers 200 for a failure too, and without the function the message counts as delivered.                                                                                                                                      |
| `E_VARIABLE_UNDECLARED`                            | Declare the variable in `variables` and read `ctx.variables`, or in `outside.<id>.variables` for a service.                                                                                                                                                                             |
| `E_RESULT_UNREAD`                                  | Look at what `ctx.deliver` answers. It says whether the service has the message, or why not, and nothing else says it.                                                                                                                                                                  |
| `E_MESSAGE_ID`                                     | Make the ID of a message from the record that it is about, or store it with the record. With the time or a random part in it, each call brings a new message.                                                                                                                           |
| `E_DELIVERY_UNDECIDED`                             | The code sends with `ctx.deliver`. Record the decision `delivery.lostAnswer`: send again after a lost answer, or not. `--check` accepts an open entry.                                                                                                                                  |
| `E_DELIVERY_UNSCHEDULED`                           | The code sends with `ctx.deliver`, and neither a job with `every` nor `reconciled` of a projection sends or starts the job that does. A waiting message then never goes out.                                                                                                            |
| `E_RAW_SEND`                                       | A job, a webhook or a lifecycle hook sends data with `ctx.outside`, and nobody waits for the answer. Send it with `ctx.deliver` from a job. A `// raw-send: <reason>` comment accepts a call whose answer the handler needs.                                                            |
| `E_MISSING_HANDLER`                                | Run `npm run regenerate` to create the handler files.                                                                                                                                                                                                                                   |
| `E_UNUSED_HANDLER`                                 | No slot uses the file. Move shared code to `src/lib/` or delete the file. Regeneration keeps it.                                                                                                                                                                                        |
| `E_GENERATED_DRIFT`                                | Run `npm run regenerate` to restore the generated files, the verify scripts and the Stop hook. It keeps the files that you edited.                                                                                                                                                      |
| `E_SHAPE`                                          | Choose one of the shapes that the message lists.                                                                                                                                                                                                                                        |
| `E_SPEC_PEER`                                      | Install compatible builds of both SDK peers, and TypeScript 6 (`npm install -D typescript@^6.0.3`).                                                                                                                                                                                     |
| `E_SPEC_TARGET`                                    | Choose an empty directory or an existing spec project. The message names the file or folder to move.                                                                                                                                                                                    |
| `E_APPROVAL_STALE`                                 | A `pending` line, which fails nothing: the approval in `workflow/approval.json` is out of date for the request, spec or invariants. Run `--workflow propose`. Then a person reviews the proposal and runs `--workflow approve`. `--ready` and `--deploy` refuse the project until then. |
| `E_WORKFLOW`                                       | A `--workflow` step cannot run: something that it needs is missing or out of date, or the folder of `start` is not empty. Do what the message says.                                                                                                                                     |
| `E_WORKFLOW_APPROVAL`                              | `--workflow approve` has no person: it runs for an agent or in CI, without a terminal, or the typed code is wrong. The reviewer runs it in their own terminal. `--unattended` records an unattended approval.                                                                           |
| `E_INVARIANTS_NOT_COMPARED`                        | A rule of `workflow/invariants.ts` never says what it compared, so a run without a matching record passes. In its `check`, call `world.compared(records.length, "<record that the rule needs>")`.                                                                                       |
| `E_TWIN_REFUSAL`                                   | The Clockify emulator had no measured answer for a request of the add-on. Compare the request with a real workspace, or have its answer recorded: `CLOCKIFY_TWIN_PROBE_QUEUE=<file>` collects such requests.                                                                            |
| `E_TWIN_STAND_IN`                                  | A transport of a test answered a write in place of the emulator, so the test passes whatever Clockify does. Send the request on with `next(request)`, or compare the write with a real workspace.                                                                                       |
| `E_DEPLOY`                                         | `--deploy` stopped. The message names the cause, such as a failed `npm run verify`, an open question, `wrangler.toml` or a `wrangler` step. Repair that cause and deploy again.                                                                                                         |
| `E_IMPACT`                                         | `--impact` cannot run: it has no operation name, no folder with an `addon.spec.json`, or no readable drift report. Give what the message asks for.                                                                                                                                      |

### Deploy

`npm run deploy` runs `create-clockify-addon --deploy` in a Worker project. It
refuses while a question of the spec is open. It runs `npm run verify` and
refuses to deploy when it fails, unless you add `-- --force`. Then it creates the D1 database on the first deploy, applies a
`migrations/` folder if the project has one, sets `ADDON_KEY` as a Worker secret
when the Worker has none (it makes no new key for a database that has installations), takes the secrets and addresses of the services in
`outside` and in `variables` from its environment, deploys with `wrangler deploy` to the Worker named in
`wrangler.toml`, and checks that the deployed `/manifest` answers 200 and
validates. It prints the URL to install by URL in Clockify and never prints a
secret. Wrangler must be logged in (`wrangler login`).

To try the next version before customers get it, run `npm run deploy -- --config wrangler.test.toml`. It deploys
another Worker with its own database and keeps its ID and URL in that file. Make the file once: copy
`wrangler.toml`, give the copy another `name` and `database_name`, put the placeholder
`00000000-0000-0000-0000-000000000000` back into `database_id`, and remove `PUBLIC_BASE_URL`, the routes and
`CLOCKIFY_PARENT_ORIGIN`. The command refuses a file that has the Worker name, a database or the address of
`wrangler.toml`.

The steps, and the same recipe for Node, are in the
[deployment guide](https://github.com/apet97/addon-ts-sdk/blob/main/docs/guides/deployment-and-operations.md#deploy-a-workers-project).

### Planted bugs

A test that only checks "answers 200 and returns a list" passes with hours that are always 0.
`npm run planted` (`create-clockify-addon --planted`, `checkPlantedBugs()` from code) finds such
tests. It changes one thing in a copy of the project, runs the project's tests on the copy and
expects one of them to fail. Three kinds of bugs are tried, in this order:

- Bugs in the kit's helpers that the add-on calls: the period is one day or one week early, the
  time zone is ignored, the end of a list is lost, deletes are lost (also those that a projection
  receives), a running timer counts, an entry exactly on a bound is wrong, or the entries belong to
  another user. Only the bugs that the add-on's
  code can meet are tried. For example, a period that the add-on reads in UTC on purpose gets no
  time-zone bug. Each file of `src` that imports the helper gets the bug by itself, so a test of one
  file does not hide another one.
- At most 20 bugs in the add-on's own code: `<` for `<=`, `+` for `-` in arithmetic on time, and a
  length that is always 0. Only places where the changed value differs in some test are used. A
  `note` lists the others: limits that no test has as an exact value, code that no test runs, and
  places after the first 20. They are no warnings, because some limits cannot be reached.
- The bugs that `tests/planted.json` lists. Each entry is
  `{ "bug": "a report without the last day", "file": "src/lib/report.ts", "from": "day <= last", "to": "day < last" }`,
  and `from` must occur in the file exactly once. For a text that the generator writes once for each page or view,
  add `"all": true`: the bug is then in each of these places. The changed file must compile.

A test notices a bug when it fails twice with the bug, and the unchanged copy passes the same test
twice at the same time. A test that fails there needs a port, a file or much time for itself. It is not
used, with `warning E_PLANTED_TEST`, and a bug that only this test notices counts as missed. `npm run ready`
and `--workflow verify` name such a test too, also when they pass.

In a project with `"runtime": "worker"`, a test can bundle `src` and run it in a Worker. The bundle has
the bug too, so such a test counts when it fails. The check records only what runs in Node, so it says "No
test in Node runs this code" also when a Worker runs it.

A missed bug prints `error E_PLANTED_BUG` with the place, what somebody would see, and what to
check. `npm run planted`, `npm run verify`, `npm run ready` and `--workflow verify` fail for it. When a test
file could not take part, it could be the one that notices the bug. Then the line is a `warning`, and only
`npm run ready` and `--workflow verify` fail.

A new project has a test that notices most of these bugs. `tests/answers.test.ts` asks each page, view and
action, as the owner and as a member, in a workspace that has the difficult cases: an entry at the first
instant of each day, a running timer, a break, time off, a second person and a time zone 14 hours ahead of UTC.
It asks at 18:30 and at 08:30 of one local day. At 08:30 it is still the day before in UTC, so a figure of
"today" that the code takes from UTC is about another day there.
In an add-on with none of these, the test plays the events of the spec and the scheduled jobs instead, and holds
what the add-on sends to Clockify and to outside services, also after a write that failed.
Run `npm run answers` when the handlers are written. It records the answers in
`tests/answers.test.ts.snapshot`. Read them: a recorded answer shows what the code does, not that it is right.
From then on a changed answer fails `npm test`. Until then the test is skipped. When a bug is missed meanwhile,
A bug at the start or the end of a period needs an entry there. When no test has one, the check hands the add-on such
an entry, and no test is missing if the add-on leaves it out itself. For that conclusion a test must show the entries
inside the same period, only one place may use the read, and the tests must run the code after it that names the entries
or a value made of them. The check does not follow a value into storage and back, and it does not count an unrun branch
that names no such value, such as `continue`.

`npm run planted` and `npm run verify` record the answers, show them and fail once, so that you read them. In an
add-on with pages, the test does not cover webhooks and what jobs do later. It does not replace
`tests/routes.test.ts`, which holds the answers that you worked out.

`npm run verify` ends with `npm run planted -- --within 60`. After 60 s it stops and prints how many
of the bugs it tried. That is no warning. Test files that call `checkInvariants` or start a Worker run
last. After 30 s the check goes on with the files that have passed. A `note` then names the files that were
too slow, and the places whose bug only they could notice. When the run tried no bug at all, its last line
is `warning E_PLANTED_TIME`: such a run proves nothing about the tests. `npm run planted`,
`npm run ready` and `--workflow verify` have no time limit and try every bug, which can take some minutes
in a project with slow tests. CI jobs can share such a run: `npm run planted -- --part 1/2` in one job and
`--part 2/2` in another one try each bug once.

A bug in the first two kinds is missed only with a reason. Either no test runs the code or
has the data that the bug needs, or the bug changes an answer of the add-on, a write to Clockify or a
write to its store, `ctx.storage` included. To be sure of a change, the check runs the test three more
times without the bug and with it, in turn. All runs without the bug must agree, and all runs with it must
show the same change. When each run with the bug shows something new, but the runs of one side differ among
themselves, the bug gets `warning E_PLANTED_UNSTABLE`. What comes and goes from run to run is no effect of
the bug: an ID that the emulator draws at random or gives to one of two records sent at once, the order
of two rows that only such an ID decides, or one more state of a page that a test reads until a job ends.
A bug without an effect is printed as a `note`, because the changed code can mean the same. A run without `--part` in which no test notices any
bug gives `warning E_PLANTED_NONE`. `npm run verify` passes with a warning, because the time limit or chance
can cause it. All warnings except `E_PLANTED_TEST` and `E_PLANTED_TIME` fail `npm run ready`.

All test processes start at the same time of the clock, so a shown minute is the same in each run.

The tests run on a copy of `src`. A test must not read the text of `src`: the check leaves out a
test that fails in an unchanged copy, with `warning E_PLANTED_TEST`. The planted code exists only in these
copies (`.planted-*`, deleted at the end). Neither package can switch a bug on in an add-on.

### Readiness

`npm run ready` runs `create-clockify-addon --ready`. It prints one line for
each check and exits with code 1 if a check fails. Add `--json` for a report
that a tool can read. The checks are:

- `spec`: the spec, handlers and generated files agree, as in `spec:check`.
- `source.*`: files in `src/`, except `src/generated/`, have no fixed Clockify
  hosts, tokens, private keys, fixed IDs or log calls that name a token. An address
  of the documentation (`docs.clockify.me`) or of the help pages
  (`clockify.me/help`) is no such host.
- `plan`: each operation in a `uses` list is available on
  `minimalSubscriptionPlan`, from the recorded plan evidence in
  `@apet97/clockify115-sdk`. Some operations need a higher plan only for another
  person's record: Clockify has adding and changing other people's time from
  BASIC. The check fails when a webhook, a job, a lifecycle hook or a link page
  uses one, because these act for the whole workspace. In a page or an action it
  is a warning, because the spec does not say whose record it is. The strict
  `spec:check` of `npm run verify` fails for the same reasons, without the warning.
- `storage` and `deployment`: the store keeps installations, `.gitignore`
  excludes `.env` and `.dev.vars`, and a D1 project has a cron trigger that keeps the period of
  each scheduled job and no `ADDON_KEY` in `wrangler.toml`. When the installation starts a job, a
  trigger must fire on each day, because it also tries a failed set-up again. The placeholder of the
  D1 database ID is a warning: the first `npm run deploy` creates the database and writes its ID.
  An environment with its own triggers must keep the periods too. Write triggers with numbers,
  because the check does not read names such as `MON`.
- `scopes`: the static scope check of `--check` and `checkAddonScopes()`. Each
  handler calls exactly the operations in its `uses` list, and each manifest
  scope is needed by one of them. A call of a kit or SDK helper counts as the
  operations that the package's `helper-operations.json` lists for the helper.
  A resource passed to your own function counts as the resource that the call
  passes.
  A direct `timeEntries.listForUser` call that can send `start` or `end` fails
  with `E_RAW_TIME_WINDOW`, unless a `// raw-time-window: <reason>` comment
  above it accepts it; the check prints each accepted call. A read of the
  process's own clock in the code a handler reaches (`Date.now()`, `new Date()`
  without an argument, `performance.timeOrigin`) fails with `E_RAW_CLOCK`,
  unless a `// raw-clock: <reason>` comment above it accepts it: a handler
  reads the time from `ctx.now()`. A call to a host that does not go through
  `ctx.outside` or `ctx.deliver`, a message to the Slack Web API without
  `readAnswer` (`E_ANSWER_UNREAD`), a message whose result the code drops
  (`E_RESULT_UNREAD`) or whose ID is another one in each call (`E_MESSAGE_ID`),
  a variable read from the environment, an
  update with an old body, because it is sent again or because another Clockify
  call runs between the read and the save (`E_STALE_RESEND`), and a stop of
  whichever timer runs (`E_RECORD_UNNAMED`) fail too, and have no such comment.
  A `// stale-resend: <reason>` comment accepts only a write that the check cannot
  follow to its function.
  An update whose body leaves out a field that Clockify then resets fails with
  `E_PARTIAL_UPDATE` (`// partial-update: <reason>`), and a call that reads the
  first page of a list and never the next one with `E_FIRST_PAGE`
  (`// first-page: <reason>`). A write of a job, a webhook or a link with `feed` that
  Clockify applies again each time that it comes, sent without `writeOnce`, fails with `E_BARE_WRITE`
  (`// bare-write: <reason>`).
  A limit in hours with a fraction fails with `E_HOURS_FRACTION`, unless a
  `// hours-fraction: <reason>` comment above it says why the number is whole or
  is no number of hours. A value with the name of an `INTEGER` column is whole,
  when no input for a fraction has that name. A read of `amount` of a detailed report row fails with
  `E_ROUNDED_AMOUNT` (`// rounded-amount: <reason>` accepts it), an expense whose
  `amount` is a value times 100 fails with `E_EXPENSE_UNITS`
  (`// expense-units: <reason>`), and time added
  to or taken off the start of a local day fails with `E_RAW_DAY_HOUR`
  (`// raw-day-hour: <reason>`). A CSV file that the code writes without `csv`
  fails with `E_RAW_CSV` (`// raw-csv: <reason>`).
  A time as text that becomes a number with `+` or `Number` is `NaN` and
  fails with `E_TIME_TEXT`. A send with `ctx.outside` where nobody waits for
  the answer fails with `E_RAW_SEND` (`// raw-send: <reason>`), a program that the
  code starts with `E_OUTSIDE_UNDECLARED` (`// raw-program: <reason>`), and a `stopTimer`
  in a project that never looks for the answer that another timer ended fails with
  `E_OTHER_STOPPED` (`// other-stopped: <reason>`). A `timeEntriesIn` with
  `running: true` in an add-on that never reads `timeEntries.listInProgress`
  fails with `E_OLDER_TIMERS` (`// older-timers: <reason>`), and so does an
  `entriesStartingIn` or `entriesInPeriod` where the spec counts timers. A `ctx.jobs.start` that an
  open run can refuse and whose answer nobody reads fails with `E_START_UNREAD`
  (`// start-unread: <reason>`). In a Worker
  project, code in `src` that uses a global of Node that Workers do not have,
  such as `Buffer`, or that imports a module of Node, such as `node:crypto`, fails
  with `E_WORKER_GLOBAL`. The check fails when it cannot run.
- `outside`: for an add-on with `outside` or `variables` in its spec, the
  services that it talks to and the variables that the operator sets.
- `packages`: a warning that names the npm packages whose code the handlers run.
  The check does not look inside them, so a person confirms that none calls a host.
- `approval`: only for a project with `workflow/PROPOSAL.md`. A warning says that nobody has approved
  the proposal, with the command for the person who does. An approval that does not cover the
  request, the spec or the rules as they are now fails.
- `decisions`: no entry of `decisions` or `questions` in the spec has
  `"by": "open"`. The finding lists the field and the values of each open one,
  and which ones the author may decide. `--check` accepts them and prints one line that
  counts them. A warning names each question that the spec raises and that has no entry at all, as
  `--workflow propose` asks it, with the values that its `choice` can have. A project without a proposal sees them only here. A question that
  only a word of the request raises needs the request in `workflow/request.md`.
- `decisions.tested`: a warning names each recorded answer that no rule, step or test tries, with
  the record that a test of it needs, such as an entry that still runs for `period.runningTimers`.
  The check looks for the record in the code of `workflow/` and `tests/`, and comments do not count.
  A test that tries an answer in another way can name the decision in its title. The check says
  nothing about a question of your own, or about an answer that a rule expects without a word, such
  as `all` for `period.entryTypes`.
- `planted`: a test notices each [planted bug](#planted-bugs), all of them tried. It runs after the other local checks.
- `key`: the manifest key is not the placeholder `replace-with-your-unique-addon-key`.
- `listing`: the manifest has a description and an icon.
- Runtime checks: the add-on runs in the local emulator. It must serve its
  manifest, send HSTS, refuse unsigned requests, requests from another
  signing key and deliveries that name another workspace, render each page with the Clockify frame policy, follow page
  access levels, and delete the installation on removal. A PostgreSQL project needs
  `CLOCKIFY_TEST_POSTGRES_URL` for these checks. A D1 project runs them in
  `miniflare`. When they cannot start, or the
  add-on process stops first, the `runtime` check fails with the reason: a Node
  version, an SDK that does not load, or the exit code and first error lines.
  The workspace has more rows than one page of each list in `uses` that the
  emulator can page through, running timers, and people with no, one and two
  team managers. The pauses of the add-on pass on the emulator's clock, so they
  cost no real time and count in `performance`. No request leaves the machine: an
  address outside it gets an empty 200 answer, and a service in `outside` gets
  `{"ok":true}`. A run that fails after such a request is a warning that names it.
- `scopes` also fails with `E_HANDLER_STUB` for each handler that nobody wrote.
- `tests.routes` and `routes.success`: the check uses the pages as a person does.
  It fills in each form of a page and sends it to its action. A field keeps what
  the page shows. An empty one gets an option of its list, a number within `min`,
  `max` and `step`, a date, a time or an address in the format of its type, or what
  its label and its hint ask for. When the action refuses a field in `errors`, the
  check corrects it by what the message says, such as "Enter a month as YYYY-MM."
  Then the jobs run, and the check presses the buttons that the pages show now. A
  view or an action that no page shows gets example values. A route that answers
  HTTP 500 to any of this fails. For a route that refuses it all, the check runs
  the project's own tests, `tests/*.test.ts`, until the route has answered one of
  them with success. It does not matter how the test calls the route. A route that
  never did fails: nothing shows that it works. The generated test of a route in
  `tests/routes.test.ts` accepts every answer below 500, so it does not count. A
  route that the check cannot judge is a warning until a test shows it: the
  emulator has no answer for one of its calls, or no record for its path.
- `pages.buttons`: it names the forms that the check filled in and the buttons that
  it pressed. A page that opens in a new workspace and breaks after somebody used
  one of them fails, and so does a form that sends to a path that is no action. A
  button that the kit adds sends the empty JSON object `{}`. An action
  that has such a button and answers HTTP 400 to that, because it needs fields,
  fails too. Declare the fields under `body` of the action, so that it gets no
  button, and draw a form with that action.
- `actions.access`: the check calls each action that every member can call as a
  plain member who just joined the workspace, so nobody gave this person a right
  in the settings of the add-on. It sends the ID of a time entry, an approval or
  a user of somebody else, or of a row that the add-on keeps about somebody
  else. The action fails when a job that it starts then changes such a record in
  Clockify, or when a row about it changes in a table of the add-on and no call
  for the member named the record. `forOthers` of the action in the spec gives
  the reason when this is meant. The check takes the fields from `body` of the
  action. When the spec does not declare them, or the action refuses each value, it
  sends the forms that the owner sees on the pages. An action is a warning when no page has a form for it, or
  when it refuses every value that the check enters.
- `components.managers`: each page and view for everyone opens for the owner, a
  member and a team manager. One that answers an error only to the team manager
  fails: such a person reads other records than a plain member.
- `pages.viewers`: when the answer to `people.viewers` is `admins`, `owner` or
  `recipients`, the check opens each page and view for everyone as a plain member.
  One that shows the member rows of time, money or time off together with the name
  of another person fails. One that shows only the rows or only the name is a
  warning, because a form for everyone can offer such a choice. A page that tells
  the member who can use it passes.
- `links.open`: the check opens the links that the add-on made during the run as a
  person who has only the link, without a login, and fills in and sends the form of
  the page. A link page or a form that answers HTTP 500 fails, and so does a feed
  with a calendar (`text/calendar`) in which two events have the same `UID` or one
  ends before it starts. A link page to which
  the run made no link is a warning, because nothing shows that it opens. So is a
  link with `feed` and `submit` whose call no test of the project sent with success:
  the check cannot know what the other system writes. An add-on without `links` has
  no such line.
- `names.escaped`: in the emulator, the name of each client, project, task and
  person and the description of each time entry end with `&lt;b&gt;"Avalon's"`. A
  page, a link page or an HTML message to an outside service that turns this into
  a tag does not escape the name, and fails: a name could put a script there.
  `html` and the blocks of the kit write each value as text, and `unsafeHtml` does
  not.
- `workspaces.apart`: the check installs the add-on in a second workspace too, with
  the same database, and people do the same there. A page, a view or a message for
  one workspace that holds a record of the other fails, and so does a removal that
  deletes rows of the other. Something that works in the first workspace only fails
  too, for example because the key of a table lacks `workspace_id`. `--check` finds
  a query that takes the rows of every workspace in the code (`E_ROWS_UNSCOPED`), and
  one that a person can change with a value (`E_SQL_VALUE`).
- `webhooks`: each event succeeds about a record of the workspace and about one
  that is gone. An event that reports a new record, such as `NEW_TIME_ENTRY`,
  comes only about a record that is there: Clockify sends it again until the
  add-on finds the record. An event whose kind of record the emulator does not
  hold is a warning.
- `webhooks.bodies`: a warning that names each webhook event of the add-on whose body no recording shows, such as `USER_UPDATED`. The emulator makes up the body of such an event, so read the record again from Clockify in the handler and try the event in a real workspace. The check says nothing when a recording shows each body.
- `jobs.schedules` and `jobs.work`: the scheduled jobs succeed, also when the
  installation, an action or a webhook started them first. Jobs with one open run
  per workspace take turns. A job that never started, that called none of its
  `uses`, or that failed after a webhook or an action is a warning, unless a test
  of the project shows it at work. A job that
  fails after an action with `start` fails the check.
- `jobs.messages`: a job goes on when a service in `outside` refuses one of its
  messages. `checkInvariants` shows it in `tests/invariants.test.ts`. Otherwise
  the check runs the job once more and refuses its first message. A job that does
  not send the others fails, and the check names the job and the message. A job
  whose messages no run showed is a warning.
- `messages.again`: a warning that names each job whose messages no person can send
  again. After ten sends a message waits for another address or a higher `attempt`,
  and no call of `ctx.deliver` in that job gives `attempt`.
- `pages.people`: the check fills the workspace up to 300 people and opens each
  page and view once more. One that sends about one request to Clockify for each
  person is a warning, with the number of its requests and the seconds that they
  take at 50 requests a second, the limit of Clockify. One report holds the time
  of everybody, and a job can store the numbers that a page shows. A page that
  opens with a few people and breaks with 300 fails.
- `jobs.requests`, for an add-on with a job that starts every 15 minutes or more
  often: such a job runs in that workspace too. One that sends more than two
  requests for each person in a run is a warning, because the pages wait for the
  same 50 requests a second.
- `jobs.people`, for a Worker only: the check runs the jobs once more in that
  workspace with 300 people. Then it runs the schedules at the hours of a week,
  first at 09:00 UTC on each day from Monday on, because a job can have more to do
  on one weekday. After a run that sends clearly more queries than ever before,
  it also starts the next one of that hour. After 30 seconds it starts no other
  hour, and it says how many of the 168 it saw. A job with much to do in each run
  can use up that time before the seventh day, which is a warning. A run that sends more than 1,000 queries to D1 fails, because
  Cloudflare ends a Worker on its free plan there. One `ctx.db.atomic([…])` counts as one query.
  The kit stops a job after 850 queries. That is fine when its next runs do the
  rest, as with `ctx.processRow`, `ctx.deliver` or a projection. So the check
  starts the job again as long as each run changes something in the database or
  in Clockify. A job that only does the same again fails, and so does one that
  has not ended after 20 runs. A job that worked with a few people and breaks
  with 300 fails too, for example because D1 takes at most 100 parameters in one
  query. The check gives the error of the job, and the weekday and hour when it
  failed in that week. A job that sends about one query for each person runs once
  more, at the hour of the week at which it sent the most, and there the kit stops
  it as early as with 2,000 people. A warning names one whose next runs would then
  not do the rest. The line says so when a job had nothing to do in that run.
- `work.seen`: names each write to Clockify that the run saw, with its number and
  its money as Clockify shows it, such as `1 expense of 2,500.00 USD`. Compare the
  amount with the one that you meant. When the run saw none of
  the writes in `uses`, the project's own tests run, and the check fails when no
  test showed one either. An answer that a test gives in the place of the emulator
  does not count. An add-on that only reads gets a warning when no job did its
  work. This check asks for one write of the whole add-on, and `checkInvariants`
  asks for each write of each handler. When the project gives `checkInvariants` a
  reason for every write in `untriedWrites`, this check prints the reasons as a
  warning.
- `lists.complete`: a warning names each list of which the add-on read a page
  and not the next one, each list that has one page or less in the emulator, and
  each list of `uses` that the run never called. A test of the project that reads
  such a list to its end, over more than one page, ends the last two warnings. It
  shows this for one place in the add-on, not for each. A detailed report is a list
  too.
  An add-on that uses no list with pages skips it.
- `records.alike`: the add-on keeps two time entries of one person with the same
  start and end apart, or two expenses with the same date and total, and an event that comes twice adds no record. This check
  comes only when a job or a webhook that gets time entries makes a record without
  `ctx.processRow`. The add-on then runs in new workspaces of the emulator: with one
  entry, with a second one that has the same times but another ID and description,
  with a second one that starts a minute later, and with the same event twice. It
  fails when the entry with the same times leads to fewer records than the later
  one, and when the event that comes twice leads to more records than the first
  time. One record for each day is no failure, because the later entry adds none
  either. Two entries that are equal in all but their ID and are taken for one are a
  warning. A job or a webhook that gets expenses is tried in the same way, with two
  expenses of one day and total, and with a second one that has another total.
  `npm run verify` tries the same.
- `updates.kept`: no update of the add-on changed a field that its body does not
  name. Clockify resets such a field, and its answer does not say so. The check
  compares the record before and after each update, and names the values.
- `input.wrong`: no page, view or action answers HTTP 500 to a missing field, a
  wrong type, a very long text, a body that is no JSON object or a wrong query.
  The query has the parameters that the code reads and the fields of the filters
  that a page shows, all wrong together and each one alone.
  Another answer, such as 503 with a reason, passes.
- `pages.outage`: each page opens while every call to Clockify answers 500, and
  while it answers 429. It also opens while only the calls of one operation fail,
  once for each operation that it calls. The kit answers for a page that lets Clockify's error
  through, with a page that says what happened. A page that answers HTTP 500
  without a document, or nothing, fails. A page also fails when it catches the
  error and shows no records: its text is then the same as in a workspace
  without them, and a person believes that there are none. So does a view that
  answers so. A time or a number that changes on each request does not count. A
  page that says that Clockify did not answer passes, and so does one that shows
  what it stored before. The check opens the links and feeds that the add-on made
  too, and a feed may break off. A page or a view with `uses` that called Clockify
  in no such visit is a warning, because nothing shows what it says then.
- `settings.limited`: an admin saves other values of the managed settings while
  Clockify refuses the first write of each kind for its rate limit, and each
  refused write comes again. The generated end-to-end test checks it too, unless
  the add-on has a scheduled job, which may repair the write later.
- `requests.limited`: Clockify refuses each write of a settings event, a webhook
  or an action until the add-on answers. The answer must come within 7 seconds for
  an event and 25 seconds for a person. A loop of your own that waits and tries
  again fails. Let the request start a job, and use `writeOnce` there. Each webhook
  gets a new record. An action whose write needs records that this run does not
  have is not shown.
- `webhooks.limited`: the write that Clockify refused in `requests.limited` comes
  later, when Clockify delivers the failed event again or from a scheduled job. A
  webhook that hides the error, or that notes the event as done before its write,
  fails, because nothing sends that write again.
- `tokens.stored`: no table of the database holds the installation token in
  plain text, read just before removal.
- `secrets.stored`: no table holds a secret that a person types in plain text, and no
  page shows it again.
  When the check fills in a form with a `secret` field, it types an example there
  and looks for it in every table. It is a warning when the action does not accept
  the form. Keep such a secret with `ctx.secrets`.
- `lifecycle.cleanup`: after removal, no row of any table in the database holds
  the workspace's ID in any column. The tables come from the database's own
  catalogue, not from the spec, so a table keyed by another column name fails
  too. A catalogue that cannot be read fails the check. A warning names each
  table that held no row of the workspace before removal, because nothing shows
  that its rows go. A removal in a test of the project, with a row in the table,
  shows it. An add-on without a table of its own skips it.
- `performance`: each page, lifecycle and webhook request answers within
  2000 ms. The Marketplace asks for fast responses without a number, so this
  budget is local.
- `logs.redacted` and `errors`: no token or key appears in the output or in an
  error report during the run.
- `invariants`: `tests/invariants.test.ts` passes, and `checkInvariants` ran at
  least one rule in it. The check warns when the
  project has no such file.
- `twin.refusals`: the emulator refused no request of the add-on. When it
  answers 501, the offline result says nothing about that operation, so compare
  it with a real workspace. The message names each operation that this check
  answered from the behaviour model or by inference, not from a recording. Try
  these in a real workspace. A request that depends on an
  example value of the checks does not count here: `routes.success` warns about it.
  A warning names each write that a `transport` of the project's own tests
  answered with a success in place of the emulator.
- `dependencies`: `npm audit` finds no high or critical vulnerability in
  production dependencies. A machine that does not reach the npm registry skips
  it, because that says nothing about the add-on. Run it elsewhere before you
  publish.

Each check has `guidance`, the Marketplace page that it enforces
(`readinessGuidance` maps check IDs to pages). `--ready` prints it under each
failed check.

`checkAddonReadiness` takes a `signal`. When it aborts, the add-on process
drops its PostgreSQL schema and stops, and the call rejects with the abort
reason. The process also drops the schema when it receives `SIGINT`, `SIGTERM`
or `SIGHUP`.

The Developer Portal also asks for descriptions, a privacy policy, screenshots
and pricing. Enter them yourself. The checker never contacts the Marketplace.

### Impact of a Clockify change

`--impact` answers which add-ons use a Clockify operation:

```bash
npx create-clockify-addon ./my-addon --impact projects.create,tags.list
npx create-clockify-addon ./addons --impact @drift-report.json --json
```

The directory is one project, or a folder that holds projects. The command prints each handler that uses the
operation, what runs the handler (a webhook with its events, a job, a page), and the file and line of each call. A
call in shared code shows under each handler that reaches it. A call that a helper such as `timeEntriesIn` makes
shows at the line that calls the helper: the command reads the `helper-operations.json` of the helper's package.
`through` names the helper, and `for some inputs only` marks an operation that the helper does not always call.

With `@`, the operations are the ones with a drifted check in the `drift-report.json` of the `clockify-ts-sdk` drift
check (`npm run drift:live -- --out <dir>`). The output also names the operations that the report could not judge.

A drifted operation that the installed client does not know is listed as not checked.

The command reads types, so it does not find a call on a client that the code passes as `any`, as a hand-written
type or as one resource in a parameter. It prints the places to read yourself: an operation in `uses` of which it
found no call, and a line that picks an operation by a computed name. The last line counts these add-ons apart. A
project that cannot be checked shows its error, and the exit code is 1.
`findAddonImpact({ directory, operations })` and `findAddonImpact({ directory, report })` return the same report.

### Studio

`npm run studio` runs `create-clockify-addon --studio` and prints a local URL,
by default `http://127.0.0.1:4747/__studio`. Set another port with `--port`,
or `--port 0` for a free one. The add-on, its pages and the Clockify emulator
share that origin, so no account, tunnel or Marketplace listing is needed. The
emulator answers under `/api/v1`, `/report/v1`, `/pto`, `/locations` and
`/screenshots`, except where the add-on has a route of its own. It
answers only calls that carry an add-on token, and the Studio refuses requests
from other sites. The page:

- previews each component and a hosted settings page, signed for the chosen
  role and theme, with the emulator's synthetic workspace data;
- installs, deactivates, activates and deletes the add-on, and saves managed
  settings from a form built from the manifest;
- sends each webhook example, or your edited payload, and sends it again with
  a new idempotency key, as Clockify does;
- starts due scheduled jobs, or starts them as if a period had passed;
- shows each page's answer, the Clockify API calls the add-on made and whether
  the emulator answered each from a recording, the stored installation and
  settings, the activity and the add-on's logs, including the SDK's one-line
  report of each failure, with tokens and keys masked;
- lists each operation in a `uses` list with the SDK's evidence for the chosen
  role and plan. The emulator answers from recordings made on a trial
  workspace, so a recorded response keeps its trial plan;
- shows the readiness checks, without `npm audit`, `invariants` and `planted`: run `npm run ready` for these.

The Studio restarts the add-on and reruns the checks after each change in
`src/`, `addon.spec.json`, `manifest.json`, `package.json`, `wrangler.toml` or
`.gitignore`. A change stops the checks still running for the previous version,
and an add-on that does not start within 60 seconds is stopped. Its store is
temporary, so each restart begins with a new installation. A PostgreSQL project
needs `CLOCKIFY_TEST_POSTGRES_URL` and gets a schema that the Studio drops when
it stops, after waiting at most 3 seconds for a running action and 3 seconds
for running jobs.

Tools can start it from code. `onEvent` receives each restart, start failure,
unexpected stop, readiness report and watch error:

```ts
import { startAddonStudio } from "create-clockify-addon";

const studio = await startAddonStudio({ directory: "./entry-audit", port: 0 });
console.log(studio.url);
await studio.close();
```

### Request workflow

`--workflow` takes a plain-language request to a verified add-on, one command per step:
`start --request "<text>"`, `propose`, `approve --by "<reviewer>" [--unattended]`, `generate`,
`verify [--no-offline]`, `audit` and `preview [--dry-run]`. `--workflow run` runs them in order and reports the step where
it stopped and what to do next; it never approves or deploys. The request, the invariants
(`workflow/invariants.ts`), the generated proposal (`workflow/PROPOSAL.md`) and the approval
(`workflow/approval.json`) live in `workflow/`, which the generator leaves alone.

```bash
npx create-clockify-addon ./short-entries --workflow start --request "List time entries shorter than an admin-set minimum on an admin sidebar page."
# write addon.spec.json and workflow/invariants.ts, then:
npx create-clockify-addon ./short-entries --workflow propose
npx create-clockify-addon ./short-entries --workflow approve --by "Reviewer Name"
npx create-clockify-addon ./short-entries --workflow run
```

The proposal starts with the decisions: the questions that the request leaves open, such as the
time zone in which a week starts, who may see the result, which amount and currency a total has,
and what happens to archived projects and deleted entries. Some ask what happens later: to the rest
of a limit when its period ends, to time that somebody logs after that, to a message that waits when
a setting changes, and to a value that somebody edits by hand. The spec raises most of them: an
operation in a `uses` list, a webhook event, a `date` input, a page, a table, a job on a schedule, a
service that gets data or a number field of the
settings form, which Clockify stores as 0 when an admin empties it. Some need a word of
the request as well, such as "managers" or "budget". A word that needs a figure, such as "far below",
raises `request.measure` when no number field gives it. No word answers or removes a question. The
words are English. "Not asked" in the proposal lists the questions that only lack the word, and
`propose` and the prompt of `approve` print them too. A request that names Cloudflare, Node.js,
PostgreSQL or SQLite raises `hosting.platform` when the spec has another `runtime` or `store`. Each
question comes with fixed example data and what each option does to it. Write each answer in
`decisions` in `addon.spec.json`:

```json
{
  "decisions": {
    "period.timeZone": { "choice": "viewer", "by": "answered" },
    "period.runningTimers": {
      "choice": "skipped",
      "by": "defaulted",
      "reason": "A timer that still runs has no length."
    }
  }
}
```

`by` is `answered` when the requester gave the answer, and `defaulted` with a `reason` when the
author chose for them; the proposal shows which. `open` says that nobody has decided yet and that
`choice` is what the code does now: `approve`, `--ready` and `--deploy` refuse it. A choice that says nothing without
its rule needs a `reason` in each case, such as `custom` of `period.rounding` or `days` of `period.lateTime`. `approve` refuses with `E_WORKFLOW_UNDECIDED`
while a question has no entry, and lists each open question, its options and the spec edit that
answers it. The approval covers the answers, so a changed answer needs a new approval.
The generator writes the choices to `src/generated/decisions.ts` for the project's code.
`npm run spec:check` reports `E_DECISION_CONTRADICTED` for code that shows another answer than the spec
records. It judges what the code writes out, and not a value that the code gets later. It compares:

| Decision                   | What the check looks at                                                                                                                                                                                                                                                                                                                                                                                                                   |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `period.timeZone`          | The time zone that `ctx.days`, `dayWindow`, `startOfDayIn`, `localPeriod` or a report request gets, and a day that is the date which UTC has now. `"UTC"` in a request whose bounds are exact instants passes.                                                                                                                                                                                                                            |
| `period.weekStart`         | The `weekStart` of `localPeriod` and of a report request. `localPeriod` without it starts a week on Monday.                                                                                                                                                                                                                                                                                                                               |
| `period.runningTimers`     | With `skipped`: the clock in place of the end that a timer lacks, also of a row of a projection, unless the code skips the timers before it counts or a `// running-timers: <reason>` comment accepts it. A read with `running: true` in code that never looks for an entry without an end. With `counted`: `timeEntriesIn` without `running: true`, and an add-on that knows time only from reports or from a projection without timers. |
| `period.entryTypes`        | The `types` of `timeEntriesIn`. With `work` also the rows of a detailed report, when no code looks at their `type`.                                                                                                                                                                                                                                                                                                                       |
| `period.rounding`          | The `rounding` of a report request. With `clockify`, `rounding: false` passes when the project rounds the hours itself.                                                                                                                                                                                                                                                                                                                   |
| `records.archivedProjects` | The `archived` of a report request. `false` leaves out the time on archived projects, and `true` reads nothing else.                                                                                                                                                                                                                                                                                                                      |

`ctx.days` without a time zone and `ctx.timeZone` hold the zone of the viewer's token, which is UTC for a
workspace owner, so they do not count as `viewer`: take the zone from `viewerCalendar`. That zone also
counts for `user`, because on a page of the viewer's own entries both are one person. The plain dates
`from` and `through` of `localPeriod` are the same in each zone, so they contradict nothing. One read for
people in several zones needs a window that is a day longer on each side, and `dayIn` then gives each
entry its day. Such a window can be in UTC: a `// wide-window: <reason>` comment above it accepts it. The
proposal lists a risk when `people.viewers` and the access level of a page disagree, and `pages.viewers` of
`--ready` looks at what such a page shows a member. The kit cannot check the other answers in code; the
reviewer and the invariants cover them. So the proposal also lists as a risk each answer that no rule and no
step of the invariants tries, and `proposeAddon` returns these as `untested`. The check `decisions.tested`
of `--ready` looks at the project's tests too.
`decisionPoints` exports the questions, the rules that raise them and their options.

A correction after the approval costs the reviewer a second approval. So `propose` first checks
everything that a later step would refuse and that needs no generated code. It refuses with
`E_WORKFLOW_FINDINGS`, lists every finding with its advice and writes no proposal. `approve` runs the
same checks again, because the proposal does not show each change to the invariants or a migration.
The findings are:

| Finding                     | What is wrong                                                                                                                                                                                                                                                               |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `E_NOT_READY`               | An operation needs a higher plan than `minimalSubscriptionPlan`, also only for other people's records, the store is `memory`, or the key is the placeholder. In `--check --strict`, also when the add-on takes one time entry or expense for another one (`records.alike`). |
| `E_INVARIANTS_TYPES`        | `workflow/invariants.ts` has a type error.                                                                                                                                                                                                                                  |
| `E_INVARIANTS_LINT`         | `npm run lint` of the project refuses `workflow/invariants.ts`.                                                                                                                                                                                                             |
| `E_TIME_TEXT`               | `workflow/invariants.ts` compares with `+text` or `Number(text)` of a time, so the rule never fails.                                                                                                                                                                        |
| `E_INVARIANTS_LOAD`         | `workflow/invariants.ts` does not load.                                                                                                                                                                                                                                     |
| `E_INVARIANTS_SETUP`        | `setup()` of the invariants throws before it needs the add-on, whose handlers do not exist yet.                                                                                                                                                                             |
| `E_INVARIANTS_IMPORT`       | `workflow/invariants.ts` imports code of the project that the approval does not cover.                                                                                                                                                                                      |
| `E_INVARIANTS_OPTION`       | An option, a fault or `upgrade.from` has an unknown name or a value that the harness or the emulator refuses.                                                                                                                                                               |
| `E_INVARIANTS_UNKNOWN_PART` | A step calls an action, view, page, webhook or setting that the spec does not have or sends the wrong method, or a fault names an operation that no `uses` list has.                                                                                                        |
| `E_MIGRATION_FAILS`         | A migration fails on an empty database. PostgreSQL migrations run only with `CLOCKIFY_TEST_POSTGRES_URL`.                                                                                                                                                                   |

The check of the steps reads a path, an event or a setting ID as the source shows it: a text, a
template, a sum of texts, a constant, a property of a constant object, a loop over a constant list or
the arguments of a helper in the file. It cannot read a variable that is assigned again, a list or an
object that other code gets, a value from another file or the result of a function. It reports nothing
for those, and a wrong name then fails the invariants test.

The invariants can import packages, types, and the files that `generate` writes to `src/generated`, also
before `generate` runs. Other code goes into `workflow/invariants.ts` itself, because the approval covers
no other file.

These checks load `typescript`, `tsx`, `eslint`, `typescript-eslint` and `@apet97/clockify115-testkit` from the project, from beside
the creator or from the folder that the command runs in. Before `generate`, do not run `npm install`
in the project's folder: `generate` refuses a folder that has another `package.json`. The lint uses the
`eslint.config.mjs` of the project. When you changed that file, run `npm install` in the project first.

A point that a person can accept is in the proposal, under "Risks to review": each operation that
deletes or overwrites a record, with who can start it, the fields of an operation that need a higher
plan, such as `billable: true` on FREE, and a table that uninstall does not empty.

The proposal then lists the spec, the plan of API effects from the behaviour model (each operation's
effect, scope and retry safety with its evidence label), the invariants and the risks. When an
earlier approval exists, "Changes since the approval" lists what to review again: scopes, operations,
webhooks, handlers, job states, migrations (also the ones that the change needs), invariants,
decisions and each other field of the spec. The digest covers this list. `propose` on an approved
add-on without a change prints one line and says so. A change to
the request, spec or invariants after approval makes `generate`, `verify`, `audit` and `preview`
refuse with `E_WORKFLOW_UNAPPROVED`. `approve` shows the proposal digest and asks for a one-time
code at an interactive terminal, and refuses in agent or CI runs; `--unattended` records an
approval marked `mode: "unattended"`, which the audit reports as a warning and the preview as a
blocker. `verify` runs `npm run verify` with the generated scripts, then the approved
`workflow/invariants.ts` from its own runner, so an edited invariants test cannot hide a broken
rule. It fails when the emulator refused a request of the add-on with 501, and when a [planted bug](#planted-bugs) goes unnoticed. `preview` writes `dist/preview/` with a self-contained bundle and `preview.json` holding the
exact deploy commands (for a Worker, those of a [test deployment](#deploy)), and fails until verify and the audit have passed for the current code;
`--dry-run` starts a Node bundle offline and compares its manifest. The functions `startAddonRequest`, `proposeAddon`, `approveAddon`,
`generateApprovedAddon`, `verifyAddon`, `auditAddon`, `buildPreview` and `runWorkflow` do the same
from code. The [request guide](https://github.com/apet97/addon-ts-sdk/blob/main/docs/guides/request-to-addon.md) explains each step.

### Generate programmatically

```ts
import {
  checkAddonReadiness,
  generateFromSpec,
  checkGeneratedAddon,
  doctorAddonSpec,
} from "create-clockify-addon";

const directory = "./entry-audit";
await generateFromSpec({ directory, spec: "./addon.spec.json" });
await doctorAddonSpec({ directory });
const { manifest, handlers, scopes } = await checkGeneratedAddon({ directory });
const { ready, checks } = await checkAddonReadiness({
  directory,
  audit: false,
});
```

Pass an `AddonSpec` object or file path as `spec`. Calling `doctorAddonSpec({ spec })`
with an object and no directory validates the input before generation.
`doctorAddonSpec` also accepts an `operations` catalog to validate against
another client build. The three functions return an `AddonSpecReport`. The
report of `generateFromSpec` also lists `kept`: each edited file or
`package.json` entry that the generator now writes differently or no longer
writes. Catch
`AddonSpecError` to read `code`, `item` and `reason`. Pass `sdkSpec`,
`clientSpec`, `testkitSpec` or `creatorSpec` to `generateFromSpec` to write
that dependency spec, for example a `file:` tarball. An explicit value
replaces the current one on regeneration.

## CLI options

Pass creator options after npm's `--` separator. `--option value` and `--option=value` both work. Run
`npm create clockify-addon@latest -- --help` for all of them. An unknown option, a wrong value or a second
directory ends with an error and a nonzero exit code, and the creator writes nothing into a directory that holds
files of another project.

| A new project      | Makes                                                                                        |
| ------------------ | -------------------------------------------------------------------------------------------- |
| `--request <text>` | The request, a starter spec and starter rules, as `--workflow start` does. `@file` reads it. |
| `--shape <shape>`  | A working add-on of one kind. Add `--request` to keep the request in the project.            |
| `--spec <file>`    | A project from a spec that you have.                                                         |

`--key` and `--name` set the manifest key and the display name for `--request` and `--shape`. Keys have 2 to 50
characters, display names 1 to 50. The runtime (`runtime`), the storage (`store`), the manifest schema
(`schemaVersion`) and the minimum plan (`minimalSubscriptionPlan`) stand in `addon.spec.json`.

## Configuration

The project reads these variables from the host. For local development, put them in `.env` on Node and in
`.dev.vars` in a Worker project. The generated `.gitignore` excludes both.

| Variable                     | Purpose                                                                             |
| ---------------------------- | ----------------------------------------------------------------------------------- |
| `PUBLIC_BASE_URL`            | The public HTTPS origin, which the manifest names                                   |
| `CLOCKIFY_PARENT_ORIGIN`     | The exact Clockify origin that embeds the pages; no wildcard or path                |
| `ADDON_KEY`                  | 32 random bytes in base64, which encrypt stored tokens. Not with the `memory` store |
| `ADDON_KEY_NEW`              | The next `ADDON_KEY`, only while you change the key                                 |
| `DATABASE_PATH`              | The SQLite file (`sqlite`)                                                          |
| `DATABASE_URL`               | The PostgreSQL database (`postgres`)                                                |
| `ALLOW_LOCAL_REQUEST_ORIGIN` | `true` takes the origin from a local request. Local development only                |
| `ALLOW_EPHEMERAL_STORAGE`    | `true` keeps the data in memory when no database is set. Local development only     |

Use `https://developer.clockify.me` as the parent origin for a developer workspace, with `DEVELOPER_MODE=true`, and
`https://app.clockify.me` for the production Clockify app. When something is missing, a Node project does not start, and
a Worker project answers 503. The log names everything that is missing or wrong.

## Runtime commands

- Node projects run `npm start`, which listens on `PORT` or `8080`. `PORT` must be an integer from `0` through
  `65535`; `0` asks the OS for a free port. The server listens on `127.0.0.1`. In a container, or behind a proxy on
  another machine, set `LISTEN_HOST=0.0.0.0`.
- Worker projects run `npm start`, which runs `wrangler dev` with the generated `wrangler.toml`.

Both serve `GET /manifest` and `GET /healthz`. On `SIGTERM` or `SIGINT`, Node waits for active requests and jobs
before it ends.

## Programmatic usage

The ESM-only package also exposes a typed programmatic API for tooling:

```bash quick-start=programmatic
npm install create-clockify-addon
```

```ts
import { createFromShape, startAddonRequest } from "create-clockify-addon";

await startAddonRequest({
  directory: "./my-addon",
  request: "Tag time entries that have no project.",
  key: "team-time",
});
await createFromShape({
  directory: "./team-hours",
  shape: "team-report",
  request: "Show the hours of the team.",
});
```

`generateFromSpec` makes a project from a spec: see [Generate from a spec](#generate-from-a-spec). It and
`createFromShape` take `sdkSpec`, so that a tool can write another version or a `file:` tarball of the SDK.
Importing `create-clockify-addon` changes no file.

## Builder guides

The repository guides own the complete installation, UI, lifecycle, webhook, and deployment flow:

- [Getting started](https://github.com/apet97/addon-ts-sdk/blob/main/docs/getting-started.md)
- [How a Clockify add-on works](https://github.com/apet97/addon-ts-sdk/blob/main/docs/how-an-addon-works.md)
- [Installation and storage](https://github.com/apet97/addon-ts-sdk/blob/main/docs/guides/installation-and-storage.md)
- [Components and UI](https://github.com/apet97/addon-ts-sdk/blob/main/docs/guides/components-and-ui.md)
- [Webhooks and idempotency](https://github.com/apet97/addon-ts-sdk/blob/main/docs/guides/webhooks-and-idempotency.md)
- [Deployment and operations](https://github.com/apet97/addon-ts-sdk/blob/main/docs/guides/deployment-and-operations.md)

## Repository development

From a repository checkout, run the creator directly with:

```bash
node ./create-clockify-addon/bin/create-clockify-addon.mjs ./my-addon --request "<what the add-on should do>"
```

`npm run verify:scaffolds` packs both packages and the client and testkit that `npm run local:setup` links. From
these packages it makes a project of each shape and of each runtime with each store, starts the Node projects,
and runs the Worker bundles in `workerd`. It needs a PostgreSQL 16 test database.
