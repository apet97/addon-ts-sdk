# Changelog

All notable changes to this SDK are recorded here.

## Unreleased

Next release: 2.0.0, because of the changes under Breaking. [`docs/migration-2.0.md`](docs/migration-2.0.md) collects them with what to change.

### Breaking

- `PUBLIC_BASE_URL` takes no path. The path was dropped without a word, so the manifest of an add-on behind a proxy at
  `https://example.com/addons/rates` sent Clockify to another place on that host, and the installation went nowhere. The
  add-on now does not start and says so, and `--deploy` stops before it replaces the Worker. Migration: give the add-on
  its own host name.
- `--check` and `--ready` find mistakes that they passed before, so a green add-on can fail: see the entries about
  `E_OUTSIDE_ADDRESS`, `E_CALL_UNFOLLOWED`, `E_PARTIAL_UPDATE`, `E_BARE_WRITE`, `E_FIELD_EMPTY`,
  `E_DECISION_CONTRADICTED`, `actions.access`, `input.wrong`, `pages.outage` and `pages.viewers` under "Fixed". Each
  message says what to change.
- `create-clockify-addon` has one generator. The first command of its README made a project without a spec, tests, a scope
  check or `verify`, so whoever took it worked without the checks of this kit. `create-clockify-addon <directory>` alone,
  or with `--runtime`, `--features`, `--schema-version` or `--plan`, now makes nothing and shows the two ways to start:
  `--shape <shape>` or `--request <text|@file>`. `--request` alone does what `--workflow start` does. The function
  `scaffoldClockifyAddon` and its types `CreateClockifyAddonOptions`, `ScaffoldClockifyAddonOptions` and
  `ClockifyAddonFeatureSet` are gone. Migration: start with a shape or a request, and write the runtime, the schema version
  and the plan in `addon.spec.json`. In code, call `createFromShape`, `startAddonRequest` or `generateFromSpec`. A project
  that the old generator made stays as it is: it uses only the SDK.
- A handler of `installed` has no Clockify client. Clockify refuses the new installation token until the add-on has
  answered `INSTALLED`, so an add-on that called Clockify there could not be installed. `create-clockify-addon` refuses
  `uses` on `lifecycle.installed` with `E_HANDLER_INSTALL_CLOCKIFY`, and `defineAddon` refuses it on `onInstalled`.
  `InstalledContext` types the handler. Migration: do the work in a job and start it as described under Added.
- Uninstall now deletes every row that names the installation. After `DELETED` removes the stored
  installation, the `/define` runtime deletes the rows of that workspace (and add-on, where the table
  has `addon_id`) from every SQL table with a `workspace_id` column, then calls `onDeleted`. An
  `onDeleted` that read its own tables will find them empty; move such reads out of uninstall. The
  sweep deletes a table before the tables its foreign keys reference. A failure of the sweep is
  reported to `onError` with source `"storage"`, tried again after `onDeleted`, and then answers
  `DELETED` with 500 instead of 2xx. The rows of removed installations are deleted again at startup
  and before the next `INSTALLED` of the same installation.
- Every Clockify request of a `/define` instance now waits for a per-workspace budget of 40
  requests per second (`requestBudget.perSecond`, 1 to 50), shared by requests, webhooks, lifecycle
  hooks and jobs. A 429 pauses that workspace for the wait it asks for. Bursts above the budget are
  slower than in 1.4.0. On D1 and PostgreSQL the budget is shared by every isolate and process
  through a new kit table, `clockify_addon_request_budget` (kit migration 3), because Clockify's
  limit counts the add-on's calls in a workspace together: each call reserves its slot with one
  upsert. A second has 38 slots at the default of 40, and a process that is held up adds one late request at most.
  `requestBudget.shared` turns this off, or on for SQLite; memory stays per process.
- `AddonErrorSource` gains `"job"` and `"storage"`, which the `/define` runtime reports, and
  `"health"`: `registerHealthEndpoint` now passes the error of a throwing check to `onError`, where
  1.4.0 dropped it. A `switch` over `context.source` whose default assigns it to `never` or calls an
  `assertNever` must handle the new values or keep a default that does not throw.
- `ClockifyAddonClient` never sends a mutation again (AM-4). Before, any method with a replayable
  body was resent after a `429`. Now only `GET`, `HEAD` and `OPTIONS` repeat after a `429`, a
  transient status or a lost response; a mutation answered with `429` throws
  `ClockifyAddonHttpError` with status 429 after one send. A later change (under Changed) resends a
  mutation that Clockify refused with its own rate-limit message, which applies nothing. Migration: read the record back before
  you send the mutation again.
- `@apet97/clockify-addon-sdk/define` no longer exports `JOB_RATE_LIMIT_WAITS`. The job bridge's
  limits now come from the paired Clockify SDK's behaviour model, and a job's read repeats within
  one budget per call, shared by the bridge guard and the Clockify SDK's retry loop:
  `policy.addon.waits` (5). The calls of `ctx.clockify` and `bridge.workspace` take no `maxRetries` and no
  `retryMutationMethods`, which change nothing there; on the full client, `bridge.client`, `maxRetries` sets
  the budget. Before, the guard's 5 waits came on top of any SDK retries, and a per-call `maxRetries` could
  multiply them. A job read answered with a 5xx is now repeated too, after the fence check; a failed fence
  check ends the call. Bound workspace calls no longer pass an explicit `maxRetries: 0`; the client's 0 still applies outside
  jobs. Before: `import { JOB_RATE_LIMIT_WAITS } from "@apet97/clockify-addon-sdk/define"`. After:
  `import { policy } from "@apet97/clockify115-sdk/behavior"` and `policy.addon.waits`.
- `AddonJobContext` gained the required members `deliver`, `outside`, `variables` and `secrets`, every other handler
  context `outside`, `variables` and `secrets`, and `DeletedContext` `outside` and `variables`. Code that only receives a
  context is unaffected. A test double that implements one needs the members.
- The job interfaces gained required members: `JobStore.listRows`, `JobContext.releaseRow` and
  `JobContext.fencedAtomic` (`@apet97/clockify-addon-sdk/jobs`), `AddonJobs.rows` and
  `AddonJobContext.sleep` (`/define`). Code that only calls the SDK is unaffected; code that
  implements one of these interfaces itself, such as a test double or a custom job store, no longer
  type-checks. Migration: add the members. A store double can delegate to a `createJobStore(db)`
  over an in-memory SQLite database; otherwise implement `listRows` as a key-ordered scan of the
  subject's rows, `releaseRow` to return `false` (nothing reopened), `fencedAtomic` as the fence
  check followed by `db.atomic`, `rows` as `listRows` on the job's subject and `sleep` as a timer
  wait.
- `create-clockify-addon --workflow approve` (and `approveAddon`) now records a person's approval
  only at an interactive terminal: it shows the proposal digest and asks for a one-time code, and
  refuses with `E_WORKFLOW_APPROVAL` without a TTY or when an agent or CI variable such as
  `CLAUDECODE`, `CODEX_SANDBOX`, `OPENCODE`, `AI_AGENT` or `CI` is set. Before, any caller, an agent
  included, could record "Approved by <name>". `workflow/approval.json` gains `mode` (`attended` or
  `unattended`). Migration: a script or benchmark that approves without a person passes
  `--unattended` (`unattended: true`); the record says unattended, `--workflow run` says so, the
  audit's new `approval` check warns and the preview lists it as a blocker.
- `buildPreview` (`--workflow preview`) now returns `ok: false` (exit code 1) until
  `--workflow verify` and then `--workflow audit` have passed for the approved files and the
  current code. Before, preview right after verify skipped the audit and reported no blockers.
  `preview.json` gains `approvedBy` and `approvalMode`.
- `create-clockify-addon --check` (and so `npm run verify`, `--ready` and `--workflow verify`) now
  reports `E_RAW_TIME_WINDOW` for a direct `timeEntries.listForUser` call in a project's `src` that
  can send `start` or `end`. Clockify reads those bounds as wall-clock time in the caller's time
  zone, so a UTC window is shifted by the installing user's offset. The operations come from
  `wallClockWindows` in the `helper-operations.json` that `@apet97/clockify115-sdk` exports; a build
  without that file fails the check with `E_SPEC_PEER`. Migration: read entries with `timeEntriesIn`
  (`/define`) or `entriesStartingIn` (`@apet97/clockify115-sdk/dates`). A call whose request is an
  object literal without `start` and `end` passes, directly or through `listAll` or an SDK pager; a
  spread counts with the keys of its type. A call under a
  `// raw-time-window: <reason>` comment passes too, and the check prints it with the reason.
- Every handler, job and link context has `now()`, the add-on's clock: the `now` given to
  `instantiate`, by default the real time. `checkInvariants` and the local host now give the add-on
  the Clockify twin's clock, where before the add-on read the real time while the twin's clock stood
  at the date the seed chose. `InvariantWorld.runSchedules` lets an hour pass for the twin too, and
  `restart({ laterMs })` moves only the add-on's clock. `create-clockify-addon --check` reports
  `E_RAW_CLOCK` for `Date.now()`, `new Date()` without an argument and `performance.timeOrigin` in
  the code a handler reaches. Migration: read the time from `ctx.now()` and give it to library code
  as an argument; a test that seeds records around a date takes the date from `world.now()`,
  or from the second argument of an `emulator` function, `(seed, drawn) => options`, whose
  `drawn.now` is where the twin's clock starts. A read under a `// raw-clock: <reason>` comment passes, and the check prints
  it with the reason. `ScopeReport.escapes` entries gain `code`, and `operation` is now optional.
- `timeEntriesIn` needs `types` in its options: `["REGULAR"]` for working time, a list of types, or `"all"`. Breaks,
  holidays and time off are time entries too, and a total counted them as work. Migration: pass `types: "all"` to keep
  what the code reads today.
- `create-clockify-addon --check` reports three mistakes with time. `E_STALE_RESEND`: an update that `writeOnce`,
  `runWrite` or `resendRefusedWrite` sends again after a 429 with the body from before the wait, also when `writeOnce` has
  a `read` and the write does not use its record. It also reports another Clockify call between the last read of the
  record and the update, because that call can wait as long as a resend. `E_HOURS_FRACTION`: a number of hours times 3600
  or 3600000 without rounding, unless a `// hours-fraction: <reason>` comment accepts it. A value with the name of an
  `INTEGER` column passes. `E_RECORD_UNNAMED`: a direct `timeEntries.updateForUser`. Migration: use `writeOnce` with a
  `read` that reads the record last, `hoursToMilliseconds` and `stopTimer`.
- `create-clockify-addon --check` reports `E_OTHER_STOPPED` for a `stopTimer` in a project that never looks for the answer
  `other-stopped`. The person had then just started another timer, and Clockify ended that one. A job that only stored
  the status passed every check, and nobody told the person. Migration: compare the status with `"other-stopped"` and
  tell the person, or give the reason in a `// other-stopped: <reason>` comment above the call.
- `create-clockify-addon --check` reports `E_ROWS_UNSCOPED` for a query on a table with a `workspace_id` column that
  does not choose its rows by it. One database holds the rows of all customers, so such a query shows, changes or
  deletes the data of another one. Migration: add `workspace_id = ?` to the `WHERE`, with `ctx.workspaceId`. The scope
  must hold on both sides of an `OR` and in each part of a `UNION`. `workspace_id <> ?`, `NOT IN` and `IS NOT NULL`
  choose no workspace. A query whose only scope is in a subquery of its `WHERE` gets no finding, because the text does
  not tell whether its IDs are unique across customers.
- `create-clockify-addon --check` reports `E_SQL_VALUE` for a query that has a value of a request in its text, or an
  unknown part between quotes. The person who enters the value could change the query and read the rows of every
  customer. Migration: write `?` in the query and give the value to `sql(text, params)`. Take the name of a column from
  a list in your code.
- `create-clockify-addon --check` reports `E_RAW_CSV` for an answer of the type `text/csv` that the code writes itself. A
  spreadsheet runs a text that starts with `=`, `+`, `-` or `@` as a formula, and every member can write one in
  Clockify. Migration: return `csv(header, rows, { filename })`, or give the reason in a `// raw-csv: <reason>` comment.
- `create-clockify-addon --check` reports `E_BODY_UNDECLARED` for an action whose form has a field that its `body` in
  the spec does not declare, because the kit drops such a field, and for one that reads the body although its page has
  only a button without fields. Migration: declare each field of the form, and leave `body` out for a form with a
  `secret` field.
- `create-clockify-addon --check` reports `E_START_UNREAD` for a `ctx.jobs.start` whose answer nobody reads, when another
  run can refuse it: the `subjectId` is one fixed text, or the job has `concurrency` `one-per-job` or `one-per-workspace`.
  The open run may be past the data that the handler changed, and the page said that the add-on checks it now. A handler
  that no person waits for may leave the answer when the started job runs on a schedule, because its next run does the
  work. Migration: read `status` of the answer, or give the reason in a `// start-unread: <reason>` comment above the call.
- `create-clockify-addon --check` reports `E_PARTIAL_UPDATE` for an update whose body leaves out a field that Clockify
  then resets. `projects.update` with a name and a rate made a project private and not billable, `projects.updateMemberships`
  with one member removed all others, and every check passed. `checkInvariants`, the generated end-to-end test and the new
  readiness check `updates.kept` find the same loss at run time, whatever the code looks like: they compare each record
  before and after an update of the add-on. Migration: build the body with the helper that the message names, such as
  `projectUpdate.body(current, …)`, or give the reason in a `// partial-update: <reason>` comment above the call.
- `create-clockify-addon --check` reports `E_FIRST_PAGE` for a direct call that reads the first page of a list when no code
  asks for the next one. Clockify's rows do not say that there are more, so such an add-on missed every row after the
  first 50. The page of a report counts in both forms of its request, with its fields inside `body` or beside it.
  Migration: read the list with `listAll`, ask for the next pages, or give the reason in a `// first-page: <reason>`
  comment above the call.
- `create-clockify-addon --check` reports `E_BARE_WRITE` for a write of a job or a webhook that Clockify applies again each
  time that it comes, such as `balances.update` and `expenses.create`, when no `writeOnce`, `runWrite` or
  `resendRefusedWrite` sends it. A job runs again after an error, so a lost answer gave a person the same days twice.
  Clockify sends a failed delivery again, so a webhook that lost one answer booked an expense twice in the emulator. The
  check follows the write through the functions of the project, and says when it cannot. Migration: send a new
  record with `ctx.processRow` and a change with `writeOnce`, in a webhook from a job that the handler starts, or give
  the reason in a `// bare-write: <reason>` comment above the call.
- `npm run verify` and `--ready` find an add-on that takes one time entry for another one. A webhook or a job that makes a
  record for an entry often looks first for a record with the same start and end, because deliveries repeat. A person can
  have two entries at the same times, and then the work for the second one was never written, and every check passed. The
  new check `records.alike` runs the add-on with such a second entry, with one that starts a minute later, and with the
  same event twice. It fails when only the entry with the same times is left out, or when the event that comes twice adds
  a record. It runs only for a job or a webhook that gets entries and makes a record without `ctx.processRow`. It does the
  same with two expenses of one day and total for a job or a webhook that gets expenses. An add-on that took one for the
  other passed, with a note about time entries.
- The type of the entry that `deliveredEntry` gives has no `tags`, `task`, `project` and `user`. Clockify answers this read
  with their IDs only (49 recorded reads), so a handler that looked for a tag in `entry.tags` compiled, passed every check
  and never did anything. Migration: compare `tagIds`, `taskId`, `projectId` and `userId`, and read `tags.list` to find a
  tag by its name.
- `create-clockify-addon --check` reports `E_REPORT_ROW_ID` for a read of `id` of a report group or row. Clockify sends the ID
  as `_id`, but the type of the client had `id` too before SDK 1.0, so such code compiled and always got `undefined`. Migration: write
  `group._id`, or `detailedRowId(row)` for a detailed or expense row.
- `create-clockify-addon --check` reports `E_PERSON_STATUS` for a comparison of a person's `status`. Clockify leaves it at
  `ACTIVE` after a deactivation, so an add-on gave work to people who had left. Migration: look for the person in
  `users.list` with `status: "ACTIVE"`.
- `create-clockify-addon --check` reports `E_EXPENSE_UNITS` for an expense whose `amount` is a value times 100. Clockify
  takes this amount in major units, but rates and invoice amounts in minor units, so the expense became 100 times too high
  and no check saw it. Migration: send the amount without the factor. In a category with a unit price it is the number of
  units. Where the 100 is a price or a number of units, give the reason in a `// expense-units: <reason>` comment above
  the call.
- `create-clockify-addon --check` no longer takes `ctx.days` without a time zone and `ctx.timeZone` as the viewer's zone. A
  workspace owner's token names no zone, so an owner got UTC days. With an answer to `period.timeZone` in the spec they are
  `E_DECISION_CONTRADICTED`. Migration: pass the `timeZone` of `viewerCalendar(ctx.clockify, ctx.claims)`, with
  `users.getCurrentUser` in `uses`.
- With the choice `counted` of `period.runningTimers`, `create-clockify-addon --check` reports `E_DECISION_CONTRADICTED`
  for a `timeEntriesIn` without `running: true`, in a handler that reads no timers another way. It also reports an add-on
  that knows time only from reports, which list no running timer, or from a projection with `running: false`. Migration:
  read the timers, or change the decision.
- With the choice `skipped` of `period.runningTimers`, `create-clockify-addon --check` reports `E_DECISION_CONTRADICTED` for
  code that puts the clock in place of the end that a timer lacks, and for `timeEntriesIn` with `running: true` where no
  code looks for an entry without an end. Migration: leave `running: true` out, or skip the entries without an end.
- `create-clockify-addon --check` reports `E_OLDER_TIMERS` for a `timeEntriesIn` with `running: true` in an add-on that
  never calls `timeEntries.listInProgress`, and for `entriesStartingIn` and `entriesInPeriod` of the Clockify SDK where
  `period.runningTimers` is `counted`. The read gives only the timers that started in the period, so an add-on for
  overlaps or working time missed an older one and passed every check. An add-on with the choice `skipped` of
  `period.runningTimers` passes, and so does a handler that edits entries and never uses the end of one. Migration: read
  `timeEntries.listInProgress` too, or give the reason in a `// older-timers: <reason>` comment above the call.
- `create-clockify-addon --check` compares the first day of a week with `period.weekStart` and reports
  `E_DECISION_CONTRADICTED`: a day written in the code, `localPeriod` without `weekStart`, which is Monday, and the day of
  `viewerCalendar`, each where the spec records another answer. Migration: pass the day that the decision names.
- `create-clockify-addon --check` reports `E_DECISION_CONTRADICTED` for a report request whose `timeZone`, `rounding`,
  `archived` or `weekStart` is written in the code and says something else than `period.timeZone`, `period.rounding`,
  `records.archivedProjects` or `period.weekStart`. `timeZone: "UTC"` passes when the bounds are exact instants. Migration:
  give the request the recorded answer.
- With the choice `work` of `period.entryTypes`, `create-clockify-addon --check` reports `E_DECISION_CONTRADICTED` for code
  that reads the rows of a detailed report and never looks at their `type`. A break is a row like any other. Migration:
  skip each row whose `type` is not `REGULAR`.

- `form()` of `/ui/blocks` does not type-check without `values` when it has fields to fill in, and
  needs the present value of each field when it also has a `hidden` field. A form that changes a saved
  record or setting and leaves `values` out shows the defaults, and the next save writes them over the
  saved values. Migration: give the saved values, or `values: {}` when nothing is saved yet.
- The page script draws the page again after an action that succeeds, and shows the result in one live
  region at the end of the page. A `table()` or `list()` with more than 1,000 rows shows the first 1,000
  and says how many there are, where it threw an error.
- `create-clockify-addon --check` reports `E_ACTION_UNREACHABLE` for an action that no page can call: one
  without a generated button whose path no code names. An action that needs a `body` or `query` field
  gets no generated button, because the button sends no fields. An action that only a caller outside the
  pages uses names that caller in the new spec field `calledBy`, and the proposal shows it. `--check`
  reports `E_ROWS_CUT` for a `table` or `list` whose rows come from `.slice(0, …)`, an SQL `LIMIT` or the
  first page of `ctx.storage.list` and that does not give `total`. It follows variables, helpers and
  spreads. A query in a loop reads all rows and passes. `--check` reports `E_FIELD_EMPTY` for a form field without
  `required: true` whose action declares it in `body` without `?`. The kit refuses an empty field there, so a person
  could not switch off a rule by emptying its field. Migration: declare `string?`, or mark the field as required.
- The creator refuses a spec that receives one event of a record and misses another that completes it
  (`E_WEBHOOK_EVENTS`). A stopped timer sends only `TIMER_STOPPED`, only `NEW_TIME_ENTRY` names the second part of a
  split, and only `TIME_ENTRY_UPDATED` reports the end of the first part when a person splits a running timer. So
  `NEW_TIME_ENTRY` needs `TIMER_STOPPED` and `TIME_ENTRY_UPDATED`, those two need each other, and `TIME_ENTRY_SPLIT`
  needs all three. An add-on with `migrations` that follows a record needs every event that adds, changes, removes or
  restores it. To leave an event out on purpose, give the reason in the new webhook field `without`; the proposal shows
  it. The events of a time-off request are one record too: a policy without approval approves a request at the moment that
  a person makes it, and only `TIME_OFF_REQUEST_WITHDRAWN` tells of a request that a person takes back. An add-on with
  `migrations` that receives `NEW_APPROVAL_REQUEST` needs `APPROVAL_REQUEST_STATUS_UPDATED`, which brings the decision. Every command that
  reads the spec gives the error. A blank reason, or the `<…>` placeholder of an advice copied as it is, is refused here, in
  `decisions` and in the comments that accept a finding, such as `// raw-clock: <reason>`.
- The creator refuses `mode: "once"` for an event that can repeat an earlier body for a new change
  (`E_WEBHOOK_MODE`), such as `TIME_ENTRY_UPDATED` or `TIME_ENTRY_DELETED`: 1 h, 2 h, 1 h ended at 2 h.
  `NEW_TIME_ENTRY` is one of them, because Clockify sends it again, with the old ID, when a person undoes a deletion.
  Migration: remove `mode`, and read the record again in the handler.
- A `NUMBER` setting takes whole numbers only, unless it has `fractions: true` in the spec or in `number()`. Clockify's
  form accepts any number, and a fraction failed later, in the job that stored it in an integer column. The add-on now
  answers `SETTINGS_UPDATED` with 400 and a message that names the field, and keeps the earlier settings. The `number`
  field of a form follows the same rule. Without `fractions`, a default that is not whole stops the generator or the start of the add-on. The proposal
  shows "whole numbers only" or "fractions allowed". The generated form of an action allows fractions for a `body`
  field of the type `number`.
- `create-clockify-addon --check` reports `E_ROUNDED_AMOUNT` for a read of `amount` of a detailed report row, which
  Clockify rounds, and names `detailedAmount`. It reports `E_RAW_DAY_HOUR` for time added to or taken off the start of
  a local day, `setUTCDate` and the like included, which is wrong around a clock change, and names `clockHourIn`. A `// rounded-amount: <reason>` or
  `// raw-day-hour: <reason>` comment above the code accepts it, and the check prints it.
- `ctx.clockify` does not send a write that breaks one of Clockify's measured input limits. The call throws the error of
  Clockify's own answer (status 400, code and message), marked as not sent, so a job can report the row as refused
  instead of unknown. `writeOnce` returns the new status `refused` with the message. A view or action that lets the
  error through answers 400 with the message instead of 500, and so does a page or a link. `inputRefusalOf(error)` gives
  the message elsewhere.
- The claim `workspaceRole` of a token has the type `ClockifyWorkspaceRole`: `"OWNER"`, `"ADMIN"` or
  `"REGULAR_USER"`. `requiredRoles` of `registerVerifiedComponent`, `isAdmin(ctx)` and the claims of
  `signTestToken` take the same type. A comparison with `"TEAM_MANAGER"` or a test token for a `"MEMBER"`
  does not compile, because Clockify never signs these roles: the token of a team manager says
  `REGULAR_USER`. The recipe `people.md` shows a view for team managers.

- `checkInvariants` fails when a rule compared no record in all runs. Each rule says how many records it
  compared: `world.compared(long.length, "an entry longer than the threshold")`. The report names the
  record that was missing (`InvariantReport.unproved`, and `ok` is false), and counts the records of each
  rule (`compared`). `--workflow propose` refuses a rule that never says it with
  `E_INVARIANTS_NOT_COMPARED`. It follows the names of a rule to their code in the file, so a helper can make the
  call. Migration: add the call to the check of each rule.
- `checkInvariants` fails when the add-on refuses an event of Clockify each time it comes, with an answer of 4xx other
  than 408, 425 and 429. The failure names the event, the reason and how often it came. Before, such a refusal stood
  only in the trace of another failure, so the check passed although the add-on never learned of the change. An event
  that a test makes with `world.clock.sendWebhook` does not count. Migration: repair the reader or the handler that
  refuses the event, and answer 2xx to an event that needs no work.
- `checkInvariants` counts how often Clockify took each write that a handler declares in `uses`
  (`InvariantReport.writes`). A write that no run made fails the check (`untried`), because no rule saw what it does.
  Migration: add the step or the record after which the add-on makes it. When no run can make it, give the reason:
  `untriedWrites: { "jobs.close timeEntries.update": "The emulator has no answer to it" }`. The proposal shows it to
  the person who approves. When the emulator refused the write each time, the report has the reason in `refusedWrites`.
- `checkInvariants` adds records, steps and faults of its own to every suite. They follow from the
  operations, events, jobs and settings of the add-on.
  - Records: two people and two projects with one name, a person who left, a team manager, a running timer,
    a person who works only from Monday to Wednesday (when the add-on reads `memberProfiles.get`, or a scheduled job
    sends messages), a break, entries over midnight and over the end of a week, an archived project with time. One more run
    has 300 people, 5,000 entries, 500 of them alike, and more than one page of each list that the add-on reads.
  - Steps: a person logs, stops, splits, deletes and restores, duplicates, clears and moves an entry; a
    rate goes to 0; a project loses its client, its task and its members; a new member joins; an admin saves the
    settings without a change; the installing user changes the time zone and the week start; a week, a month and a
    year end; the add-on is down for three weeks, and one with a scheduled job for ten weeks. An entry can be exactly as long as a number in the settings.
  - Faults: one operation or one record fails for good, Clockify refuses a write, limits the rate of writes or hangs on
    a read, a delivery comes late, twice or never, two deliveries come in the wrong order or together, a new entry is
    not found at first, a person edits the entry that the add-on writes, also when the answer to the write got lost, a
    record goes while a list is read, and the second look can fail, the process stops in the middle of a job, and an
    outside service refuses a message, is down, asks to wait, loses its answer, or answers after a person changed an
    entry or an admin decided on time off or a timesheet.

  Each run has three of these steps, every second one with a fault. `defaults` of the suite weighs one or leaves it
  out with a reason. The proposal shows each reason to the person who approves, and refuses a reason or a weight that
  it cannot read in the suite itself. Migration: let a step choose a person
  from `world.people()`, because the workspace also has a person who left, and an entry that
  `world.everyday(id)` does not claim.

- `checkInvariants` fails when a page shows the ID of a person, a project, a client, a task, a tag or a group that has a
  name. The ID may stand beside a name that two of them have. Migration: show the name. When the reader needs the ID,
  give the reason: `showsIds: { "/settings": "The form asks for the ID of a project" }`. The report and
  `workflow/PROPOSAL.md` show it.
- `--check` reports `E_DATE_TYPED` for a text field whose name, hint or description asks for a day as `YYYY-MM-DD`. A
  person who writes `16.12.2026` got an error there. Migration: use `date()` from `@apet97/clockify-addon-sdk/ui/blocks`.
  The action still gets `YYYY-MM-DD`.
- A page of `defineComponent` has `lang="en"` unless it gives `language`. Before, it took the language of the person, so a
  screen reader spoke English text with German or Japanese sounds. Migration: a page whose own text follows the person
  gives `language: ctx.claims.language`.
- `createJobRunner` and `jobOptions` refuse a `renewIntervalMs` that is not shorter than `leaseMs`, unless `autoRenew` is
  false: such a run lost its job at the end of the first lease. Without `renewIntervalMs`, the lease is renewed after a
  quarter of its time, and after 30 seconds at most, so a lease of 30 seconds or less works too. Migration: leave
  `renewIntervalMs` out, or give one that is shorter than the lease.

### Changed

- `npm run planted` starts its test processes with less work: node loads the plain ES modules of packages without the
  loader of the project, and a source file that is the same in the next copy is not compiled again. This needs Node 22.15
  or later. An older Node runs them as before.
- `--workflow propose` and `--workflow approve` start the invariants once and not twice, which saves a second or more.
- The clock of `checkInvariants` and `openTwin` waits less real time. It paused 50 ms before each wait of 5 s
  or more, also when the process had no other work. When a stand-in for an outside service held a call, the clock waited
  for the deadline of the call in real time. Now it pauses only for work that it cannot see, and it jumps to the deadline
  of a held call. The add-on sees the same times as before.
- `workflow/PROPOSAL.md` of an add-on without tables no longer says "Stored tables: none". It says that handlers can keep
  data in `ctx.storage` and `ctx.secrets`. The risk of an add-on that follows time entries without a job names the
  documented repeats of a refused delivery: at most four, the last one 72 hours later. Before, it said 24 hours. An
  approved add-on with one of these texts needs one new approval.
- The generated `wrangler.toml` turns on `[observability]`, so Cloudflare keeps the log of the Worker. The operations
  guide told authors to keep that table, and no project had it. Add it by hand to a project that `npm run deploy` has
  changed.
- The note of a new handler with `timeEntries.create`, `timeEntries.createForUser` or `expenses.create` in `uses` says
  that Clockify saves the record as not billable when the call sends no `billable`, also on a billable project.
- `--workflow preview` gives a Worker project the command of a test deployment,
  `npm run deploy -- --config wrangler.test.toml`. Before, it uploaded a version of the deployed Worker, which applied
  the new migrations to the database of its customers and told the author to replace its `ADDON_KEY`. `dist/preview` has
  no `wrangler.toml` now. A missing `wrangler.test.toml` is a blocker that says how to make the file.
- `checkInvariants` repeats a delivery that it held back as Clockify documents it: after 1, 11 and 31 minutes, and the
  last time after 72 hours. Before, it repeated it five times, the last time after 105 minutes. After a longer outage the
  event stays missing for about three days, unless a job reads the records again. The first three gaps are measured. The
  72 hours come from Clockify's help page, and no recording shows them.
- A failed webhook is kept for 30 days. Its row holds the whole content of the webhook, and it stayed until the handler
  accepted it or the add-on was uninstalled. Each start of the add-on and each new failure now delete the older rows of
  all installations. If you still need them, copy the table `clockify_addon_webhook_failures` before you update.
- `create-clockify-addon` formats with Prettier 3.10.3 (before: 3.10.1), and a new project pins the same version. Both
  versions format the files of the examples the same way.
- The SDK needs `jose` 6.3.1 or later (before: 6.2.12). It copies the header and the payload that it gives to a key
  resolver, so a resolver cannot change what is verified. What the SDK accepts and refuses stays the same.
- `npm run verify` and `--planted` fail when a run proves that the tests of a project miss a planted bug, with
  `error E_PLANTED_BUG`. Before, they only warned, so a green `verify` said little about the tests. They still pass for a
  bug that the time limit left out, for one that nobody can decide, and while a test file took no part. When the answers
  of `tests/answers.test.ts` are not recorded yet, the command records and shows them. Migration: read them, run it
  again, and write the check that each line names.
- `npm run verify` runs the new script `verify:steps` and keeps the result of a run that passed. `--ready` then does not
  run the rules and the planted bugs again, while no file of the project and no package of the kit has changed. In doubt
  it runs them. Migration: `npm run regenerate` writes both scripts.
- `projectNames` adds the client to a name that two projects share, such as `Site (Acme)` and `Site (no client)`. Before,
  both had the same label in tables, forms, messages and files, such as the alerts of the shape `threshold-alert` and the
  CSV file of `scheduled-export`. Migration: where a rule, a test or a reader of such a file compares the label
  with the name of the project, expect the client beside a shared name, or compare the ID. The page of the shape
  `team-report` does the same.
- The proposal asks `delivery.freeDays` when the request speaks of reminders, a scheduled job sends messages and no
  handler reads on which days a person works. A person who works part time then gets a reminder on a free day.
  Migration: read `workingDays` with `memberProfiles.get`, or answer `any-day` with a reason.
- The kit keeps its own values in `clockify_addon_data` under names with a slash, such as `kit/secrets` and `kit/setup`.
  `ctx.storage` refuses such a name, so an add-on cannot overwrite them.
- Each page of the `build-clockify-addon` skill fits into one answer of an agent's shell, which cuts a longer one to 2 KB.
  `SKILL.md` has at most 8,000 bytes and says first when an add-on is done. A recipe has at most 10,000. The long recipes
  are split: `context.md`, `emulator.md`, `import-job.md`, `installation-job.md`, `invariants.md`, `invariants-world.md`,
  `open-questions.md`, `send-message.md`, `slack-message.md`, `spec-parts.md`, `time-checks.md`, `typed-address.md`,
  `view-action.md`, `work-shifts.md` and `workflow-verify.md` are new. `npm run docs:agents:check` fails when a page is
  too long.
- `--ready` and `--workflow propose` refuse a webhook, a job, a lifecycle hook or a link page that adds
  or changes time entries when `minimalSubscriptionPlan` is FREE. These act for the whole workspace, and
  Clockify has adding and changing other people's time from BASIC. A page or an action with such an
  operation gets a warning that names the condition. Set `minimalSubscriptionPlan` to `BASIC`.
- The period of a scheduled job counts from the check that started its last run. Before, it counted
  from the end of the run, and an hourly job ran every 65 minutes. The receipt of the run keeps the
  time of that check (jobs migration 7), so all processes on one database count from the same moment.
  A job starts early only by the difference between the clocks of two machines. A Worker counts from
  the time for which its cron trigger was planned. Give your own scheduler's time with
  `addon.runSchedules({ now })`. Without it, a job is due from one minute before its period ends. An
  index on the job receipts (jobs migration 6) finds the last start.
- A job receipt stays for seven days. After that, the next start of the same subject deletes it, at
  most 500 receipts in one start. Before, a job that ran every five minutes added 288 rows a day for
  each installation, and none went away. The receipts of open runs and the newest receipt stay.
- `npm run lint` and `npm run typecheck` of a project with `workflow/invariants.ts` read the `workflow/` folder too. Run
  `npm run regenerate` in an existing project. `--workflow propose` refuses the same mistakes with `E_INVARIANTS_LINT`,
  so that a correction does not cost a second approval. It loads `eslint` and
  `typescript-eslint` for this, and uses the `eslint.config.mjs` of the project when there is one.
- `checkInvariants` runs the scheduled jobs at the end of a run when the suite has no `settle` and a rule in `settled` does
  not hold yet, and then checks again. Before, a rule that only a job keeps failed there, although the add-on was right.
- `checkInvariants` names the place of an error that no rule reports: `setup`, `step`, `settle`, `upgrade` or
  `uninstall`. Before, an error in `settle` was reported as "failed in install". `InvariantPhase` has the new members
  `setup` and `settle`.
- The kit stores a digest of the statements of each migration beside its version, on SQLite, PostgreSQL and D1. When a
  version that ran has other statements at a later start, the add-on does not start, and the error names the version and
  says what to do. Before, the kit skipped the changed version in silence, and the add-on failed later with "no such
  column". A database without digests gets them at the next start. A new layout of a statement is no change: line breaks,
  comments, the last semicolon, and white space beside a bracket or a comma.
- New projects set `noUncheckedIndexedAccess` in `tsconfig.json`, with and without a spec. A match
  or a list item that can be missing has `undefined` in its type. An existing project keeps its
  `tsconfig.json`; add the option there.
- The `tsconfig.json` of a new spec project has the language level of its Node version: `target` and `lib` are `ES2025`.
  Before, `findLast` or `Object.groupBy` failed the type check, and in `workflow/invariants.ts` they failed `propose`,
  although Node and Workers have them. In an existing project `npm run regenerate` changes a `tsconfig.json` that you
  did not edit.
- The `eslint.config.mjs` of a new spec project no longer has the rule `no-unnecessary-condition`. The
  rule failed `npm run verify` on a guard such as `entry.timeInterval?.start`, because the types call
  the field never null. The types were wrong about some fields, in which Clockify sends null, so such
  a guard is no mistake. `switch-exhaustiveness-check` stays. In an existing project
  `npm run regenerate` removes the rule from a file that you did not edit. An edited file stays as it
  is, so delete the rule there.
- Every generated spec project has `engines.node` `>=24.15.0`, a Worker project too. On an older Node
  a creator command for a spec project prints which version it needs. The creator stops below 22.13,
  where it cannot run.
- `--ready` passes a new D1 project with a warning about the placeholder of the database ID, because the first
  `npm run deploy` creates the database and writes its ID. Before, it failed the project, and an invented ID passed.
- `--ready` gives no advice to run `npm install` in a project that `npm run local:new` made. Its `node_modules` is a
  link to a checkout, so that command must not run there. The check `dependencies` is skipped.
- `--ready` reports `dependencies` as skipped when `npm audit` gets no answer from the registry,
  because that says nothing about the add-on. A project without `package-lock.json` gets a warning
  that names the missing file.
- `--ready` fails when the cron triggers in `wrangler.toml` do not keep the period of each scheduled
  job, and names the trigger that does. It judges the top level and each environment that has its
  own triggers alone, accepts more triggers than a job needs, and names a trigger that it cannot
  read. When the installation starts a job, it asks for a trigger on each day, which also tries a
  failed set-up again.
- `--check` follows a Clockify resource that the code passes to a function of the project, as in
  `budgetsOf(project, ctx.clockify.tasks)`. Before, it reported the operation as unused and advised
  to remove it. It follows both sides of a condition, a function typed by a type alias, an interface
  or overloads, and the whole client typed by shape. It reads `tasks["list"]` as `tasks.list`. Where
  it cannot see which resource the code uses, as in a loop over resources, it reports the new finding
  `E_CALL_UNFOLLOWED` with the way that works.
- The page handler is the one place that draws a page. After an action succeeds, the page script asks it
  for the page again, with the token in a header, and shows the new content. It keeps the focus, the
  scroll position, the page of each table and what a person typed in other forms. A refusal changes
  nothing on the page. A component or settings path accepts `x-addon-token` from its own origin for this.
- A `form()` without `action` chooses what its page shows, such as a period; `parseQuery` reads it.
  Several such forms on one page keep each other's fields. `rowPart` shows a long list in parts.
  `date()`, `hidden()`, `file()` and `labels` of a dropdown are new form fields, and a dropdown with
  more than 7 options is a select list. `file()` sends the text of a UTF-8 file. `MAX_TEXT_LENGTH` is
  1,048,576 and was 100,000, so a form takes what the server takes; a larger form gets a message.
- The page script sends `false` for a clear checkbox, and shows the answer of each action when several
  run at the same time. After an action that ends its link page, the page shows only the result.
- The generated page of a spec project draws a form for each action that gets no button, a top-level
  action with `start` included. It draws none for an action with a required `query` field, because a
  form sends no query.
- The description of `ctx.clockify` names the token of each kind of handler: the viewer's for a
  component, a view and an action, and the installation's for a webhook, a lifecycle hook, a job and
  a link page.
- `checkInvariants` runs the add-on on the emulator's clock alone. A pause of the add-on (`ctx.sleep`,
  the wait after a 429 or a 5xx, `writeOnce`, the job runner, `setTimeout`) lets all other work run
  first and then moves that clock, with no wait in real time. Two waits end in the order of their
  times. Work outside the event loop (files, `node:crypto`, `node:zlib`, WebCrypto, `node:http`, child
  processes, the database) keeps its real time, so a deadline next to it does not come early. The
  invariants of the examples run 3 to 5 times faster where they wait.
- The generated `tests/twin.ts` starts the add-on in the test process on every target with `openTwin`
  of `@apet97/clockify-addon-sdk/testing`. `ctx.now()` is the emulator's clock, and `decisions` is
  `"model"` by default. `startTwin` takes `transport` for the requests to Clockify and returns
  `runSchedules({ at })`, `advance`, `now`, `finished`, `app`, `db`, `errors` and `outside`, what the
  add-on sent to its outside services.
- `checkInvariants`, `world.action`, `world.restart` and `startTwin` refuse an option that they do
  not know.
- `create-clockify-addon --check` refuses a Worker project whose code in `src` uses a global that Node
  has and Workers do not, such as `Buffer`, `process` or `setImmediate` (`E_WORKER_GLOBAL`). The tests
  with `tests/twin.ts` run the handlers in Node, where such code passes. A project with
  `nodejs_compat` in `wrangler.toml` may use them.
- `create-clockify-addon --workflow verify` runs the approved invariants once, always with its own
  runner. The generated `tests/invariants.test.ts` skips itself during that step. Node options in an
  `.npmrc` or in `NODE_OPTIONS`, such as `--test-name-pattern`, do not reach the runner. A project
  that keeps an older invariants test runs them twice.
- A project made without a spec also receives `TIMER_STOPPED`, at `/webhooks/timer-stopped`. Every delivery
  reaches `onWebhook`, also a repeated one: a timer can run again and stop at the same end, and an undone
  deletion sends `NEW_TIME_ENTRY` with the old ID.
- The proposal no longer advises `mode: "once"` for a webhook without operations when a job of the
  add-on reads from Clockify: such a webhook starts the job, and `once` would drop a real change.
- A page, view, action, link or feed whose Clockify call fails answers with a status and a text that
  fit the failure, where every one but a missing record answered HTTP 500. A rate limit, a 5xx or a
  lost answer gives 503 with `Retry-After` (Clockify's own wait, else 30 seconds). A refusal gives 403,
  401 or 500 without it. After a write that Clockify can have applied, or a job that the handler
  started, no answer asks for the same request again. Each one says how many changes are saved, how many got no clear
  answer and were not sent again, what to check first, and when Clockify takes requests again. A component page shows the text as a document in the add-on's style; the other
  routes answer `{ "error": … }`. A link handler can now throw `HttpError`, and a missing record gives
  404 there too. A caller that looked for 500 must look for 503. Webhooks still answer 500.
- The kit gives each request its time once: 25 s where a person waits (a page, view, action, link or feed), 7 s where
  Clockify waits (a webhook or a lifecycle hook). It starts no wait that ends later. During a longer pause after a 429, a
  call gets that 429 at once, and `writeOnce` returns `rate-limited`, `not-sent` or `unresolved`. Before, an action whose
  write was refused with `Retry-After: 30` gave no answer for 30 s. A job waits as long as Clockify asks, as before.
- A read (GET or HEAD) that gets a 429 in a lifecycle hook, a link page or a feed goes out again after the pause, at most
  twice, as in a page. Before, one 429 failed the settings event, and nobody saw Clockify send such an event again.
- When the handler of a lifecycle or settings event fails after a rate limit, or a handler takes longer than Clockify
  waits, the error that the kit reports says where the work belongs: in a job that the handler starts.
- The page script of the UI blocks shows the `error` text of a failed action or link page, and
  `callAction` and `callView` add it to the message of the error that they throw.
- `create-clockify-addon --check --strict` (and so `npm run verify`) fails with `E_HANDLER_STUB` on every
  webhook, job, action, view and link handler and every projection handler that is still the generated stub, also
  without `uses`, and on a page that shows only its title, also when a view belongs to it. A generated form or button on
  the page is enough. The message says that a view and an action work without a page. A stub with an edited comment is
  still a stub.
  `--workflow complete` uses the same rule. A plain `--check` lists them as pending.
- The proposal asks who may see the result (`people.viewers`) also for a view at the top of the spec, and compares
  the answer with its `accessLevel`. Before, only an add-on with a page or a link got the question.
- `--ready` uses the add-on in a workspace with records in it, and has new checks. `routes.success` fails when a
  view or action answers HTTP 500 to example values, or refuses them while no test that somebody wrote calls it.
  The test must call the whole path, with a value for each parameter, and the method. A route whose path got no ID
  of a record is a warning. `pages.buttons` fails when an action needs fields and its page has a button for it: a
  button sends none, so every click got HTTP 400. `input.wrong` fails on an HTTP 500 that wrong input causes;
  another answer, such as 503 with a reason, passes. `pages.outage` opens each page while Clockify answers 500 and
  429, and fails one that breaks. `tests.routes`, `jobs.work` and `lists.complete` warn about a route test that
  nobody wrote, a job that failed or never called Clockify, and a list that was read in part or that the emulator
  cannot page through. Each run of a job counts only its own calls. `webhooks` sends each event about a record that
  exists and, unless it reports a new record, about one that is gone. `lifecycle.cleanup` warns about each table
  that held no row to delete. Requests to addresses outside the machine are answered locally with an empty 200, and
  those to a service in `outside` with `{}`. A run that fails after such a request is a warning that names it.
- `--ready` uses the pages of an add-on as a person does. It fills in each form with what the page offers, corrects a
  field that the action refuses by what `errors` says about it, lets the jobs work on what was saved, and presses
  the buttons that the pages show then. An action that no page shows still gets example values. So a job that waits
  for the data of a form is no warning, and an error that needs a saved row is found. `pages.buttons` names the
  forms and buttons, and fails for a page that breaks after one was used and for a form that sends to no action.
- `routes.success` of `--ready` counts the routes that answered with success while the project's own tests ran, and no
  longer reads the text of the tests. So a test can call a route through a helper of its own, and a test that only
  sees a refusal shows nothing. The tests run only when a route refused what the check itself sent.
- `--ready` has the check `links.open` for an add-on with `links`: it opens the links that the add-on made as a person
  who has only the link, sends the form of the page, and fails one that breaks. It also fails a calendar feed in which
  two events have the same `UID`, so that a calendar app shows one of them, or in which one ends before it starts. It
  warns about a link page to which the run made no link.
- `--ready` has the check `names.escaped`. In the emulator, the names of clients, projects, tasks and people and the
  descriptions of time entries end with `&lt;b&gt;` and quotes, and a page or an HTML message that shows a tag there or
  an attribute that ends at a quote fails.
- `--ready` has the check `workspaces.apart`: it installs the add-on in a second workspace with the same database, and
  fails when one of the two sees, sends or deletes a record of the other.
- A page gets no generated button for an action whose path the code of the project names, as a form of the page does.
  `npm run regenerate` takes such a button away from a page that has one.
- The error for a `body` that declares `<field>:clear` says how an action reads the box that clears a secret.
- `--ready` says at its end that it did not run `npm run verify`.
- `--ready` has the check `pages.people`: it opens each page and view in a workspace with 300 people. It warns about one
  that asks Clockify about once for each person, with the number of requests and the seconds that they take, and fails
  one that breaks only there.
- The shape `team-report` reads one detailed report for everybody instead of the entries of each person, so its page
  opens without a wait in a large workspace. It allows at most 31 days, because Clockify refuses a longer report on the
  plan FREE. Its tables begin with the most hours.
- `--ready` has the check `jobs.people` for a Worker: it runs the jobs in a workspace with 300 people, and fails one
  that sends more than 1,000 queries to D1 in one run or that breaks only there. A job that the kit stops before that
  limit runs again as long as each run does something new. It passes when it comes to its end, and fails when a run only
  does the same again, or when it has not ended after 20 runs. The check also runs the schedules at the hours of
  a week, first at one hour of each day, because a job can have more to do on one weekday. After 30 seconds it starts no
  other hour, and it says how many of the 168 it saw.
- `watchUpdates` no longer reports a lost `assigneeId` when the update of a task names `assigneeIds`: both fields say who works
  on the task.
- `jobs.people` of `--ready` starts a stopped job that starts over again at the same hour a week later. Before, it came on
  another day, so a job with too much work on one day of the week passed.
- `jobs.people` of `--ready` warns about a job of a Worker that fits with 300 people and does not end with 2,000: the kit
  stops each run before the limit of D1, and the next one begins with the first person again. Before, the check passed.
- `input.wrong` of `--ready` names the action that accepted a wrong value when a page breaks on that value later. It
  blamed the query of the page before.
- `secrets.stored` of `--ready` fails also when a page shows a secret again that a person typed, because everybody who
  can open the page can then read it. Migration: show only whether there is one, with `set` of the `secret` field.
- `secrets.stored` of `--ready` looks at the forms that the check fills in, so it also covers a form with a list or a
  date that the action needs.
- `--ready` has the check `work.seen`. It fails when the add-on declares writes to Clockify and neither the run nor a
  test of the project showed one, because the other checks then say only that nothing broke. An answer that a test gives
  in the place of the emulator does not count. The check names each write with its number and its money, such as
  `expenses.create: 1 expense of 2,500.00 USD`, so that an amount in the wrong unit shows. An add-on that only reads and
  whose jobs did no work gets a warning.
- A test of the project ends the warnings of `--ready` that ask for one: `jobs.work` when the job works there, `work.seen`,
  `lists.complete` when a list of more than one page is read to its end, and `lifecycle.cleanup` when a removal deletes
  the rows of the table. Before, only `routes.success` looked at the project's tests.
- The check `decisions` of `--ready` warns about each question that the spec raises and that has no entry in it, as
  `--workflow propose` asks it. It said "No question of the spec is open" before, because it looked only at entries with
  `"by": "open"`. The warning gives the values that each `choice` can have.
- `--ready` warns when nobody has approved `workflow/PROPOSAL.md`, with the command for the person who does. When a job
  fails with 300 people, `jobs.people` gives the job's own error and the weekday and hour, and names the 100 parameters
  of D1 only for that error.
- `pages.outage` of `--ready` also fails a page or a view that catches Clockify's error and then answers as in a workspace
  without records. A person believes such a page. One that says that Clockify did not answer passes, in any language, and
  so does one that shows what it stored before.
- The check `auth.foreign` of `--ready` also sends requests with a token that Clockify signed for another add-on in the
  same workspace. Clockify signs the tokens of all add-ons with one key, so an add-on that checks the signature only
  accepts them. The check now calls the views and the actions too, not only the installation, the pages and the webhooks.
- `--ready` has the check `actions.access`. It calls each action that every member can call as a plain member who just
  joined, with the ID of another person's time entry, approval, user or row, and fails when a started job or a table of
  the add-on then changes for that person and nothing asked Clockify for the member. When the spec does not declare the
  fields of the action, the check sends the forms that the owner sees. The new field `forOthers` of an action gives the
  reason when every member may do this. The proposal shows it. The spec refuses it for an action that only admins can call.
- `lists.complete` of `--ready` also names each list of `uses` that the run never called, and a detailed report of which
  the add-on saw only one page. It skips an add-on that uses no list with pages. Before, all of these passed. Clockify's
  recordings say which lists have pages: the holidays come all at once.
- `fillWorkspace` gives every second record values in the fields that Clockify resets when an update leaves them out, such
  as the note of a client. Without them a run could not show the loss.
- `fillWorkspace` adds a time entry of the owner without a description. An add-on that looks for such entries now has
  something to do in `--ready` and in the generated test.
- The handler stubs of the four PATCHes that replace a list or a group of fields, such as `projects.updateMemberships`,
  build the body from the record, as those of a PUT do. `E_STALE_RESEND` covers these PATCHes too.
- `--ready` runs the add-on with `openTwin`, on the emulator's clock. The pauses of the add-on cost no real time
  and still count against the 2 seconds of `performance`. The time that the emulator takes to answer does not count, so
  a busy computer fails no page that is right. The kit loads its modules before that clock starts, so a slow loader ends
  no deadline of a request.
- The generated `tests/addon.e2e.test.ts` runs in the same workspace, sends the same deliveries of each webhook
  event, accepts a scheduled job that the installation or an action started first, and lets scheduled jobs with one
  open run per workspace take turns. `jobs.schedules` of `--ready` does the same. An existing project keeps its
  file; delete it and run `npm run regenerate` to get the new one.
- `@apet97/clockify-addon-sdk/testing` exports `fillWorkspace` and `exampleDeliveries`, which both use.
- `checkInvariants` takes about a third of the time in a D1 project. The generated tests and `--ready` open the database
  with `localD1` of `@apet97/clockify-addon-sdk/testing`, which is new and sends workerd one request for each query,
  about five times as fast as Miniflare's `dispatchFetch`.
  D1's own limits still apply. Replace the function `database` in an older `tests/invariants.test.ts` to use it.
- `parseForm` throws `FormError` for an input that is not an object, so an action answers a body without a JSON
  object with 400 instead of 500. It threw a `TypeError`.
- A view, action or page answers 404 for an ID with characters that no Clockify ID has, such as a space, instead
  of 500.
- `npm run verify` of a spec project fails while a handler that lists operations in `uses` is still
  the generated stub, and names the handler. It runs `create-clockify-addon --check --strict`.
  `npm run verify:fast` and the Stop hook still pass and print the handler as `pending`, so work in
  steps is not blocked. Before, a project with unwritten handlers passed `npm run verify`. A new
  project therefore fails `npm run verify` until its handlers are written; the creator README now
  starts with `npm run verify:fast`.
- A generated handler stub shows the helper to use for an operation, where a package's
  `helper-operations.json` names one. For `timeEntries.listForUser` it shows `timeEntriesIn` with
  `dayWindow` in place of the direct call and its `start` and `end` parameters.

- The README, `AGENTS.md` and `llms.txt` (generated by `npm run docs:agents`) describe the resend
  after Clockify's own 429, the measured add-on token facts, plan and role checks, the local host's
  51 webhook events and `npm run deploy`. No runtime change.
- `writeOnce` sends a write again when Clockify refuses it for its own rate limit: a 429 whose `message` is "Too many requests!" or "Too many requests", which Clockify answers before applying the write (measured on app.clockify.me on 2026-11-18 and 2026-11-19; the peer SDK's model records `rate.apiKey.applied` and `rate.addon.applied` as owner-stated `no`, from the owner production measurement, app.clockify.me). The peer SDK's `runWrite` waits the refusal's `Retry-After` (at most 60 s) or 1 s doubling up to 10 s, plus a random jitter of up to half that pause, at most 10 times, and runs the new `beforeResend` option before each resend; a job's `ctx.clockify` checks the job's fence before every send, so a worker that lost the job sends nothing more. A write refused on every send returns the new status `rate-limited` (`sends`, `retryAfterMs`), safe to send later. A 429 with any other body, a timeout and a 5xx still read back and are never resent. The migration kit stops with `CLOCKIFY_RATE_LIMITED` and releases the row when Clockify refused a create on every send, and passes the job's signal so a lost lease ends the pause. `ClockifyAddonClient` sends a write again after the same refusal through the peer SDK's shared `resendRefusedWrite` (without the peer SDK, or with a stream body, it still sends once), and `ClockifyAddonHttpError` carries the refusal's `retryAfterMs`. The CSV time import sends a row Clockify refused on every send again in a later run, under its next attempt key, instead of rejecting it. The request budget still never resends a write itself; agent docs, the skill and the benchmark contract say when a 429 write may be sent again.
- The local host (`--host`, `--trigger <event>`, `host.trigger(event)`) now makes the twin send every
  webhook event in the manifest schema, not only entry, timer, tag, client, project and task events:
  rates, user groups, user profiles, expenses, assignments, invoices, approval requests, time-off
  requests and balances, workspace users, and split or restored entries. App-only changes go
  through the testkit's `act()`. A plan without the feature, or a role that cannot make the change,
  answers `not-triggered` with a reason naming the plan or role; before, these events answered
  `not-triggered` on every plan.
- `/define` add-ons accept Clockify's invoice and user deliveries (`NEW_INVOICE`, `INVOICE_UPDATED`,
  `USER_*`), which carry no `workspaceId`, on the signed token's workspace; they answered 401
  before. The rule is the pinned SDK codec's: other events still need a matching `workspaceId`.
- Webhook deduplication keys an expense or assignment delivery by its `id`, as recorded live, when
  it has no `expenseId` or `assignmentId`; before, the key was read from the missing field.
- A `/define` view, action or page handler that lets a Clockify call fail because the record does
  not exist now answers 404 `{ "error": "Clockify has no record with that ID." }` instead of 500.
  It covers HTTP 404 and HTTP 400 code 501 "... doesn't belong to Workspace", which Clockify answers
  for an unknown or malformed ID (`classifyClockifyError(error)?.code === "not_found"`), and an ID
  the bridge refuses to send because it cannot name a record, now `MalformedClockifyIdError`, a
  `BridgeGuardError`. Other errors still answer 500.
- A view or action request that carries no credential at all (no `x-addon-token`, `auth_token`,
  cookie or `Authorization`) now answers 401 whatever its origin headers say. A request with a
  credential but from another origin, or without same-origin metadata, still answers 403.
- `create-clockify-addon` writes `tests/twin.ts` and `tests/routes.test.ts` in every project with views
  or actions, on Node (SQLite, memory or Postgres, in a fresh schema of `CLOCKIFY_TEST_POSTGRES_URL`)
  and on Workers (memory or D1, in Miniflare): one passing test per view and action that calls it with
  a signed viewer token against the emulator (`startTwin`, `twin.call`, `twin.user`,
  `twin.anonymous`). The e2e smoke test accepts any answer below 500 that accepts the caller from a route that starts no job. A
  handler stub shows a replace-style update such as `tags.update` with
  `body: tagUpdate.body(current, { ...changes })` first.
- `PlanJournalRecord` lists the fields the paired SDK now stores in a plan journal record:
  `reservedAt`, `baseline` (a create's matching IDs when it was reserved) and `candidate` (the one new
  match a create waits on until it is adopted or rejected). `sqlPlanJournal` already stored the whole
  record, so existing journals keep working.
- `checkInvariants` checks invariants once the world has settled. After installation, each step,
  an upgrade and `settle`, it lets virtual time pass (the add-on's clock, the schedule and the
  twin's) until the twin has made every webhook redelivery it scheduled, up to its last attempt,
  and only then evaluates the rules. Clockify sends a refused delivery again (34 to 58 s later in
  the three recorded cases; the twin's default follows the schedule measured live, 60 s, 11 min
  and 31 min after a refused attempt, and once more 72 hours later, as Clockify documents, and
  `emulator: { webhookRetryMs }` sets another), so a handler that throws on a 429 and relies on that
  redelivery no longer fails a run that real Clockify would converge. A handler that answers 2xx
  and drops the work is still caught, and a delivery the twin gave up on is named in the trace
  (`Clockify gave up on <event> after <n> attempts`). Before a redelivery, queued `clockify-429` and
  `proxy-429` faults whose `retryAfter` (default 0) has passed are dropped, as the add-on's quota
  window is one second: a leftover 429 no longer refuses an attempt made half a minute later. A
  sustained fault such as `server-error` still applies. Needs the paired testkit's
  `clearFaults`. A rule that must hold before the
  redeliveries sets `immediate: true` on `AddonInvariant`; it is also checked straight after each
  step. Before, every rule ran straight after the step. Needs the paired testkit's `dueAt` on
  `events`.
- `checkInvariants` now chooses the whole world of a run from its seed (`InvariantSetting`), where every
  run was the workspace owner in UTC on ENTERPRISE in USD with weeks from Monday:
  - the time zone of the user who installs the add-on and the time at which the twin's clock starts.
    Clockify reads the `start` and `end` of a time-entry list (`timeEntries.listForUser`) as
    wall-clock time in the caller's time zone, and an add-on's installation token calls as the
    installing user (measured on 2026-12-21). Consecutive seeds take UTC, America/New_York,
    America/Los_Angeles, Europe/Belgrade, Asia/Kolkata and Pacific/Chatham in turn; the clock starts
    within three hours of a Monday 00:00 UTC or of a daylight-saving change of that zone in 2026;
  - the role of the installing user, `owner` or `admin`;
  - the plan, FREE to ENTERPRISE and TRIAL, at or above the manifest's `minimalSubscriptionPlan`;
  - the currency (USD, EUR or JPY), the first day of the user's week and of the workspace's week,
    which can differ, and the time zone of the add-on's own process (`TZ`).

  A suite that passed may now fail: read entries of a window with `timeEntriesIn`, take the currency,
  the week start and the zone from Clockify, and say so on the page when the plan or the role refuses
  a value. `world.setting` holds the world of the run, and `setting: { plan: "PRO" }` holds a part of
  it at one value. An `emulator` function gets it as its second argument.

- When a rule fails, `checkInvariants` runs the seed again in simpler worlds.
  `InvariantFailure.setting` is the simplest world that still fails, `needs` names the parts that the
  failure needs, and the report says both. The seed alone still replays the failure. With `upgrade`,
  the upgrade is now a second run of the first seed, so that a replay finds it too.
- A request of the add-on that the twin refuses with HTTP 501 no longer passes in silence.
  `InvariantReport.refusals` lists each one, and `checkInvariants` writes one line
  `warning E_TWIN_REFUSAL <operation> …`: the offline result says nothing about that operation.
  `refusalLog` (`@apet97/clockify-addon-sdk/testing`) does the same for a test's own twin. `openTwin`
  and the generated `tests/addon.e2e.test.ts` use it. Each watches the twin itself, so a `transport`
  that answers in its place hides no refusal, and leaves out requests without an add-on token, which
  are a person's.
- A step or a rule of `checkInvariants` that calls an action, a view or a page that the add-on does not declare fails the
  run, and the message names the wrong path and the declared ones. This holds for `world.action`,
  `world.clock.sendFromComponent` and `world.clock.sendComponent`. Before, the add-on answered 404, and a step that did
  not look at the answer passed although it had done nothing.
- `world.userFetch` of `checkInvariants` throws when the twin has no measured answer (HTTP 501), so the run fails
  and names the request. Before, a step that went on after a 501 changed nothing, and nobody saw that its suite
  checked less. Change such a step to a request that Clockify's recordings cover.
- `create-clockify-addon --ready` has two new checks. `invariants` runs the project's
  `tests/invariants.test.ts`, and warns when the project has none. `twin.refusals` fails when the
  Clockify twin refused a request of the add-on with 501, in the runtime checks or in the invariants.
  `invariants` also fails when the test ran no rule, for example because it is skipped: when every rule
  held, `checkInvariants` writes `checkInvariants: <n> rules held in <n> runs.`, and the check looks for it.
  `--workflow verify` has the same check under the name `twin`, for its whole run. Before, an add-on that
  caught the error passed both. `checkAddonReadiness({ invariants: false })` leaves the invariants out.
  The local host's report and `state()` list the refused requests in `refusals`. The runtime checks now
  run the twin with `decisions: "model"`, as `checkInvariants` does.
- `twin.refusals` warns when the `transport` of the project's tests answers a write of the add-on itself. The emulator
  never got such a write, but the check said that it had "a measured answer for each request". `startTwin` and
  `checkInvariants` write one line `warning E_TWIN_STAND_IN <operation>` for each such operation.
- `checkInvariants` takes the faults that no step has met yet away while its rules run, and puts them back for the next
  step. Before, a rule that opened a page could meet the fault that a step was to meet.
- `checkInvariants` aims each twin fault at the add-on's own requests (those that send
  `X-Addon-Token`) unless the fault sets `caller`, and so does `world.clock.inject` inside a run.
  Before, an injected fault such as `clockify-429` took the next matching request from any caller,
  so a step's own `world.userFetch` request could receive it and fail the run through no fault of
  the add-on. Set `caller: "user"` to aim a fault at the steps' requests, or `caller: "any"` for
  the previous behaviour. Needs the paired testkit's `caller` fault option.
- `checkInvariants` (`@apet97/clockify-addon-sdk/testing`) now runs the twin with `decisions: "model"`
  unless `emulator` sets `decisions`. A request no recording covers, such as adding a tag to an untagged
  entry, is answered from the behaviour model instead of failing with a local 501, so the request
  workflow's generated invariants can verify such add-ons. Pass `emulator: { decisions: "recorded" }`
  for the old behaviour. The workflow's starter invariants, `request-workflow.md` and `offline-test.md`
  say so.
- The paired Clockify SDK now publishes `T | null` for the fields Clockify returns as `null` (for example
  `timeInterval.end` and `duration` of a running entry, `projectId`, `taskId`, `tagIds` and `description` of
  time entries, and nullable rate objects); the full list is in the SDK changelog. The add-on SDK's own
  declarations are unchanged. Add-on code that reads these fields from the typed client should test for
  `null` as well as `undefined`; the examples, reference apps and benchmark solutions pass unchanged.

- `ClockifyAddonClient` delays, deadlines, attempts and read statuses, the job defaults, the webhook
  reconcile passes and lease, the incoming body limit, the `Retry-After` parsing, the clockify115
  failure messages and the reference examples' page sizes, page ceilings and row limits are read from
  the behaviour model (`src/generated/behavior-policy.ts`, generated from the paired
  `@apet97/clockify115-sdk`, and `policy.addon` in the examples) instead of local literals. The values
  are the same, and the exported job and body constants keep their literal types; their declarations
  now read `DEFAULT_JOB_LEASE_MS: 120000` instead of `DEFAULT_JOB_LEASE_MS = 120000`.
- The bridge guard and `requestedWait` read the rate-limit status (`policy.errors.rateStatus`),
  a job read's default repeat budget (`policy.addon.waits`), the default wait
  (`policy.addon.fallback`) and the longest server-directed wait (`policy.addon.hintCap`) from
  `src/generated/behavior-policy.ts`, and `listAll` and `timeEntriesIn` their page size (`policy.paging.cap`). `npm run generate:behavior -w @apet97/clockify-addon-sdk`
  writes that file from the paired SDK's `behavior-model.json`, so the add-on runs without the
  optional SDK peer, and `verify:generated` fails when it differs from the paired model. The values
  are the same.
- The CSV import example reads its settle and absence waits from `policy.lag` in
  `@apet97/clockify115-sdk/behavior`. The waits are the same.
- `npm run pair:build` accepts generated source that clockify-ts-sdk commits under
  `wrapper/generated`, as well as the built `version.ts`.
- `npm run regenerate`, `npm run typecheck` and `npm test` of a generated project end with the line "The add-on is done
  only when npm run verify passes." Agents built an add-on that did its work and stopped after one of these commands, and
  most of these add-ons failed `npm run verify`: on the format, on an operation that no handler uses, or on a handler that
  was still the stub. `--spec`, `--shape` and `--regenerate` also print the next steps before this line: the handlers
  that are still stubs, `npm test`, `npm run format` and `npm run verify`. The line of the other two commands comes from
  the new generated scripts `posttypecheck` and `posttest`. `npm run verify` and `npm run verify:fast` call both commands
  with `--ignore-scripts`, so that the line does not appear in the middle of them. A `pretest` or `posttest` of your own
  does not run there any more: put such a check into `test`. Run `npm run regenerate` in an existing project.
- `E_OPERATION_UNUSED` says how to end for a page or a lifecycle hook that is still the generated stub: "Implement it, or
  remove the operation from uses." When a view or an action does the work of the page, the finding names it:
  "components.hours.views.week calls it already. Remove it from the uses of components.hours." Before, it said only
  "Implement it.", also when the list was the whole fault.
- The spec schema, the main skill page and `E_ACTION_UNREACHABLE` say that a view or an action needs no component. The
  schema called them routes "that pages call", so agents declared an empty sidebar page for an add-on that only answers a
  route.
- The handler stub says in which unit a handler writes an expense, below the call of `expenses.create` and
  `expenses.update`: "amount: in major units, 12.5 is 12.50; in a category with a unit price, the number of units." The
  text of `workspaceCurrency` in a stub said that all amounts of Clockify are in minor units. An add-on that followed it
  booked an expense 100 times too high. Existing handlers do not change, so check each `amount` that you write.
- The recipes for a webhook handler and for a view or an action name what an update can lose while Clockify answers 200:
  `timeEntries.update` without `end` turns a finished entry into a running timer, and `tasks.update` without
  `assigneeIds` and `userGroupIds` removes the assignees of the task.
  `llms.txt` said that the units are unknown; it names them now.

### Fixed

- The skill starts with a whole `addon.spec.json` and a whole handler. It says that the path of a view or an action is served
  as it stands, that the generator needs no network beside its packages, and what a server written by hand must do itself.
  Authors who read about shapes and fields first wrote the server by hand, where `npm run verify` checks nothing.
- `npm run planted` no longer asks for a test of an entry at the edge of a period when the add-on leaves it out itself. An
  add-on that reads all time and then picks its days has no entry there, and the message did not say how to test that. The check
  now hands the add-on such an entry, and as a control others inside the same period. No test is missing only when the
  control changes something that somebody can see, the edge does not, and no other code can use what was read: no second
  user of the same read, and no code after it that no test runs. Otherwise the message holds the lines of a test:
  the clock, the entry to save, the call and what to compare. It also names the code beside the read that no test runs.
- `E_RAW_SEND` and the page about outside services say how to take back a call whose answer was lost: store a record before
  the call, and delete it only when the service confirms. Authors stored the call after a good answer only, so an add-on
  forgot a call that the service had taken.
- The skill names `outside` and `ctx.outside` in the step that writes the spec, before a handler is written. The page about
  outside services and the messages `E_OUTSIDE_UNDECLARED` and `E_VARIABLE_UNDECLARED` say how to start an add-on before
  the operator has its values: with an example value in `.env`. Authors read a variable from the environment and called
  the service with `fetch`, because a declared variable without a value stops the start.
- A red `npm run verify` ends with a line that says so: the add-on is not done, which check failed, that no check after it
  ran, and to repair its first error. The first lines of the generated `AGENTS.md` say when the add-on is done. Agents
  stopped with a red `verify`, because the first error stood far above the end and nothing said that checks were left out.
- The recorded answers of `tests/answers.test.ts` show more of a right add-on, so fewer planted bugs need a test of the
  author. A field for a currency gets `USD`, and one for a mail address gets an address, where `example` gave only the
  refusal. An outside service answers a call about one day with the example of that day. For each time zone that a
  setting starts with, the workspace has an entry at the first instant of each day there. `edgeWorkspace` takes these
  zones as its third argument.
- `requests.limited` of `--ready` gives each webhook a new record. A webhook that works once for each record had done its
  work already, so the check said "No settings event, webhook or action wrote to Clockify in this run" and showed
  nothing. The new check `webhooks.limited` fails when a write that Clockify refused for its rate limit never comes: not
  when Clockify delivers the event again, and not from a scheduled job.
- `--check` sees a call of Clockify through a value whose type is `any` or a type of the project, such as
  `interface Context { clockify: any }`. It said `E_OPERATION_UNUSED` about an operation that the code calls, and it did
  not see an undeclared one. Where it still cannot connect a call with the client, it names the place
  (`E_CALL_UNFOLLOWED`) and does not say that there is no call.
- `npm run planted` and `npm run verify` left a step to the author that the kit can do. When a bug is missed and nobody
  recorded the answers of `tests/answers.test.ts`, the command now records them, shows them and fails once, so that
  somebody reads them. With `--json` and in `--workflow verify` it writes nothing.
- `ctx.outside` and `ctx.deliver` call a service on the same computer over plain http, such as a test service at
  `http://127.0.0.1:4400/api`, when the operator gives the address in `address.variable`. The add-on refused to start with
  such a value, so authors called the service with `fetch`, and `npm run verify` then rejected that. An address that a
  person types, that the spec fixes or that belongs to another computer is still https only, and a deployment to Workers refuses it.
- `verify` counts a second user of a test also when the add-on reads only the viewer's own entries. It said that no test
  had one, whatever the test did.
- `tests/answers.test.ts` asks with an amount in a text field that is named like one, and an action with two days gets two
  different days. The add-on answered both with a refusal, so no planted bug could change the answer.
- `verify` finds the same planted bugs sooner in an add-on with slow tests. Each bug meets the quick test files first, and
  a copy ends a request to an outside service at the add-on's own deadline. It waited for up to five minutes of real time.
- An add-on with only webhooks or jobs gets a `tests/answers.test.ts` too. It had none, so an add-on that did the right
  thing got `E_PLANTED_BUG` until its author wrote a test for each edge of a period. The test plays the events and the
  jobs and holds what the add-on sends, also after a write that failed.
- The generated `tests/answers.test.ts` asked for the month `example` when a text field was called `month`, so it held
  only the refusal, and each bug in the figures was missed. It now picks a month, year, day, time or time zone of its
  workspace by the last word of the name. `edgeWorkspace` has entries on three days more at its end, for an add-on that
  reads a little more than its period. Migration: after `npm run regenerate`, run `npm run answers` and read what
  changed.
- `npm run planted` missed the bugs `start` and `end` for a period with an edge that is not a whole second, such as
  23:59:59.999. No entry of Clockify can lie there, so no test could notice them.
- The message of `E_VARIABLE_UNDECLARED` for a folder or a file of the add-on's own data, such as `DATA_DIR`, says that
  data belongs in `ctx.storage` or `ctx.db`, which need no variable. The skill has a page about acting at an exact time, `exact-time.md`.
- `npm run planted` gave `E_PLANTED_UNSTABLE` by chance for an add-on that sends several new records at once, because the
  emulator counts its new IDs and either record could get the first one. The check now names a new record by what the
  add-on sent. A row that stores the ID of the wrong record still counts as an effect.
- The message of `E_BARE_WRITE` says that another record with the same values does not show that yours was sent. Two
  add-ons that skipped a write for that reason lost working hours.
- The generated `tests/addon.e2e.test.ts` of a Node project passes on a busy machine. It failed with `fetch failed` and
  `ECONNRESET` when the machine held the test up for more than some seconds: the server had closed the resting
  connection that the next request took. Each request now has a connection of its own. Run `npm run regenerate`. A test
  that you edited stays as it is: add `request.headers.set("connection", "close");` to its function `dispatch`.
- The example time-off requests of `fillWorkspace` lie on working days. Some were for a Saturday or a Sunday, which
  Clockify refuses, so a page that counts working days showed 0 days for them.
- A step of `checkInvariants` can close time without a cast: `world.approve(userId, at)` approves a person's week, and
  `world.lock(until)` sets the lock date of the workspace. A cast on `isLocked` gave a world in which Clockify still
  changed the entry.
- `checkInvariants` passed a job that never sends when something else called the same outside service, such as the
  connection test of a settings page or a GET before the message. When the add-on sends with `ctx.deliver`, only a
  message of a job counts in `report.writes` as `outside.mail request`. With several such services, a write with
  `ctx.outside.<id>.fetch` counts too once a job was seen to send, or once `untriedWrites` says why none does. Migration:
  add a step after which a message is due, or give the reason in `untriedWrites`.
- `checkInvariants` failed a right job with `concurrency: "parallel"` when the run beside it took the other messages
  each time that a service refused one: "only another run at the same time sent its other messages". The same steps come
  again at the same moments, so a repeat showed nothing. Now the runs beside it wait in the last repeat until the run
  with the refused message goes on or ends. A job that stops at a refused message still fails.
- `npm run ready` gives the error of the failed test as the reason why the invariants fail. An error that the add-on
  logged with `console.error` came first in the output, so a rule that proved nothing was reported as "Request timed
  out", one of the outages that `checkInvariants` causes on purpose. On Node 22 the reason was only the number of tests and
  their time.
- The documented Express setup gives a feed the text of a Slack command or of a form, and `ctx.request.rawBody` for the
  signature of the sender. `ctx.body` was `undefined` there, and the call still got a 200. An application that has only
  `express.json` needs the second parser and `verify` from the [routing guide](addon-sdk/docs/routing.md#request-body-limits).
- The guide about storage says what a wrong `ADDON_KEY` looks like: webhooks answer 401 and jobs fail, and the log names
  the workspace, while pages and `/healthz` still answer 200. It said that each page answers 500.
- When Clockify refuses a change because the time is approved or before the lock date, the person reads that, and who can
  help. The answer was "Clockify does not give you access to this. Ask a workspace admin.", which is false for approved
  time: no admin can change it either. `classifyClockifyFailure` gives `forbidden` with the new reasons `approved` and
  `locked`. Migration: handle the two in code that lists all reasons, such as a `switch`.
- A page, view, action, link or feed answers after 25 seconds when Clockify accepts a read and never answers it. The
  frame stayed blank for three minutes, the client's own limit, before the page said that Clockify did not answer. This
  holds for the reports and other reads that are a POST too. A write is not cut off, and neither are the calls of
  jobs and webhooks. Migration: start a job for a single read that takes longer than 25 seconds, because it fails there.
- After a crash, the next attempt of Clockify handles the webhook that was running. A delivery kept the turn of its record
  for 60 seconds, but Clockify sends it again after 18 to 61 seconds and then only 11 minutes later. So the data of the
  record stayed old for those minutes, and a newer change of it was accepted and not handled. The turn now lasts 15
  seconds, twice the time of a webhook handler. A handler that runs longer than that can lose its turn, and a repeat can
  then run beside it. A replay of a failed webhook keeps the 60 seconds. Migration: move work that takes longer into a
  job, or set `webhookLeaseMs` of `instantiate`.
- A form of the page script marks a date or a number that the browser cannot read, such as 31.02.2026 or a day and a month
  without a year, and sends nothing. The value of such a field is empty, so an optional date field went out as if nobody
  had typed in it, and the add-on answered for another period without a word.
- The page script saves a file under its whole name when the name holds a semicolon. `Smith; Jones 2026-11.csv` was saved
  as `Smith`, without its extension.
- The result bar at the lower edge of a page no longer hides the field or button that gets the focus when its text is
  long, such as the address of a feed in a narrow window. The space was fixed at `11em`; it is now the height of the bar.
- A person can start a job while the schedules run. The hourly check of an add-on with many installations took all four
  places for jobs until every workspace had its run, and each button that starts a job was refused with `too-many-jobs`
  for that time. Jobs with `every` now take at most half of the places (`maxConcurrentJobs`), and one at least. The check
  of many workspaces takes longer for it: raise `maxConcurrentJobs` when it must be quicker. The recipe for a background
  job no longer says that a run is open when the start had no place.
- A component type or webhook event that an older `schemaVersion` does not have is refused with its place in
  `addon.spec.json`, the version and the way out. The refusal was `/components/1/type must be equal to one of the allowed
values`, a place in the generated manifest.
- `npm run planted`, `npm run verify` and `npm run ready` of a PostgreSQL project leave no schema in the test database.
  At a time limit or a signal they kill the tests that run, and such a test drops nothing, so each `npm run verify` left
  some. The run now notes each schema that its tests make, and drops what is left at its end.
- The generated `tests/answers.test.ts` asks at 08:30 of the local day too, when it is still the day before in UTC. It
  asked only at 18:30, when both have the same date. A right `dayIn(ctx.now(), timeZone)` was then stopped with
  `E_PLANTED_BUG`, and a "today" taken from UTC had the same figures as the right one. `edgeWorkspace(day, hour)` takes
  the hour. Migration: run `npm run answers` once after `npm run regenerate`, and read what is new in the snapshot.
  Without it `npm test` fails, because the snapshot has no answers for 08:30.
- `create-clockify-addon --check` refuses the date that UTC has now as the day of a day helper, with
  `E_DECISION_CONTRADICTED`, such as `localPeriod(new Date(ctx.now()).toISOString().slice(0, 10), { timeZone })`, when the spec records another
  time zone than a fixed one. Far from UTC, a person saw the hours of yesterday or tomorrow for a part of each day.
  Migration: take the day from `dayIn(ctx.now(), timeZone)`.
- `--ready` prints each check when it has ended. It printed nothing until all of them had ended, for 6 minutes and more
  in a Worker project with rules, although a failure such as an open question was known after seconds. `--json` still
  prints one report at the end, and `checkAddonReadiness` takes `onCheck`.
- `checkInvariants` runs an add-on with the memory store on SQLite in memory. It opened that database and then refused it
  with "The configured store does not match the database", so in a project with `store: memory` the generated test of
  the rules, and with it `npm run verify`, could not pass.
- The shape `import` starts on a Worker. Its job imported `node:timers/promises`, which a Worker does not have, so the
  deployed add-on could not start after a change of the runtime in `addon.spec.json`. The job, and that of the example
  `csv-time-import`, now waits with the global `setTimeout`.
- `create-clockify-addon --check` reports `E_WORKER_GLOBAL` also for an import of a module of Node in a Worker project
  without `nodejs_compat`. The offline tests run in Node, so they passed, and `--ready` said that no check failed. An
  installed npm package with the name of such a module, such as `buffer`, passes: the bundler takes it.
- `--ready` fails a page or a view that shows a plain member the records of other people when the spec answers
  `people.viewers` with `admins`, `owner` or `recipients`. Only `--workflow propose` compared the two, so whoever worked
  without a proposal got no word. The new check `pages.viewers` looks at what the page shows the member: a page for
  everyone that says who can use it passes.
- `--ready` finds a page that hides the failure of one read after another one succeeded, such as a page that shows 0.00
  hours for each person whose entries it could not read. `pages.outage` let all calls fail together, so the page
  stopped at its first read, and the check said that no page answers as if the workspace had no records. It now lets the
  calls of one operation at a time fail too, and each person has worked today while it looks.
- The `docker run` command of `--workflow preview` keeps the SQLite file in a volume named after the add-on,
  `<key>-data`. Each add-on got the volume `addon-data`, so two on one Docker host used one database, and the uninstall
  of one deleted the customer's rows of the other. An add-on that runs with `addon-data` alone keeps its data there:
  leave that name in its command.
- The deployment guide says how to make a backup, and how to restore one with SQLite after a crash. A copy of the file of
  a running add-on lacks the newest rows or all of them, and a backup put beside the old `addon.sqlite-wal` got the old
  rows back or was malformed.
- The commands that the deployment guide gives for the move from SQLite to D1, and for a test copy of a D1 database,
  import an add-on with managed settings. D1 refused the rows with a foreign key error, and those of the move also when a
  text had a line break.
- `npm run regenerate` in a project that uses a checkout of this repository stops when the checkout was not built since
  its last update, and names the commands. It wrote files that the older build refused, with type errors that did not
  name the build.
- `npm run local:setup` refuses a `clockify-ts-sdk` checkout beside this one that does not contain the pinned commit, and
  ends with "Not ready" and `npm run pair:build` when no record says that the build of that checkout is current. It said
  "Ready", and the build then deleted `addon-sdk/dist` and stopped.
- The spec in the skill's recipe for hosted settings declares the operations that its handler calls. The copied recipe did
  not compile, and `--check` refused it. The recipe also says where the file is that the handler imports.
- `jobs.people` sees each day of the week also for a job that runs once a day. When `--ready` started after 17:00 UTC, its
  steps of 25 hours went over midnight and left one weekday out, and a job with too much to do on that day passed.
- The receipt of a job that the kit stopped before the limit of D1, and the check `jobs.people`, say that 1,000 queries are
  the limit of Cloudflare's free plan and that the kit counts with them on each plan. They gave it as the limit of every
  Worker, although the paid plan allows 10,000.
- The planted bugs of a PostgreSQL project name each schema that they could not drop at the end, with the statement that
  drops it and the reason. They said nothing, and one schema that a session still held kept all the others there too.
- `--ready` drops its PostgreSQL schema also when it is stopped while the add-on is busy, such as with loading its code. That
  process was killed after 5 seconds, and its schema stayed in the test database.
- `--workflow verify` removes the folder of its invariants run also when the signal that stops it arrives while the file in
  that folder is written. It sometimes ended with `ENOTEMPTY` and exit code 1.
- A Hebrew or Arabic name no longer pulls a number to its other side. In a line such as `<name>, 15 Dec 2026` a
  browser shows the 15 left of the name and the month right of it. The name now comes after the numbers in the entries
  of the shape `bulk-fix`, the result and the heading of workspace-doctor, the alerts of budget-alerts, and the links
  and the audit trail of client-approval.
- Three examples show words in place of a bare ID when a record is gone: `required-fields-audit` for a person who left
  the workspace, `client-rates` for such a person and for a client that was deleted before the next comparison, and
  `approval-payroll` for a person of whom its settings have no name. `checkInvariants` fails a page that shows such an
  ID.
- `approval-payroll`: the hourly check reads the week of a person again before it calls it changed. It reads half a
  year of a person in pages, and an entry that somebody deleted between two pages hid an entry of another week. That
  week lost its approval, or was flagged as changed after the export, although nobody had touched it.
- `approval-payroll` never prepares or exports a week that lacks an entry of a person with more than 200 rows in it. When
  another entry was deleted while the pages were read, both in the preparation and in the check before the export, the
  batch had too few hours and nobody was told. The add-on now reads such a week until two reads in a row agree. When they
  do not, the job fails and starts again in the next hour.
- `approval-nudges` reminds the managers on Wednesday also when more than about 850 people have open timesheets and
  Clockify names the managers of one person only, because somebody is team manager of a user group. Each run stopped
  before the limit of D1 and the next one started again with the first person, so nobody got a message. A run now asks
  for 300 people and keeps the answers for that day, and the next runs ask for the others.
- `approval-nudges` sends no reminder to somebody who submitted while a manager approves another timesheet. With more
  than 200 open timesheets, each approval during a read moved the list up, and a request on the edge of a page was on
  neither page. The job now reads the pages again from the last one to the first, as client-approval does.
- `calendar-import`: the next meeting of a series is a new entry again when the calendar cancelled the one before it,
  whose entry nobody knows about because the answer of Clockify was lost. For a series that is rare or has one other
  meeting left, the page said about the next meeting that its entry is uncertain or that it moves, and brought no
  entry in.
- A person picks an export by its name in the shape `scheduled-export` to renew its address or to remove it, as in
  data-feeds. They copied a 36-character ID from the table into a field, and the ID of the wrong row stops the nightly
  export of another tool. The forms are there only when an export is, and the answers say export and not feed.
- The example csv-time-import and the shape `import` say that the import starts in the moment after Start. Until the job
  ran, the page showed "Started." and still asked the admin to press Start.
- The example csv-time-import and the shape `import` say that there is nothing to import when no row of a file waits,
  and show no Start button. They asked the admin to press Start, and then said that the import is complete.
- The example csv-time-import and the shape `import` do not import a row whose length was corrected in the file after
  its import. Clockify accepts entries that overlap, so the corrected row became a second entry at the same start, and
  the reports and the invoice had both times. The row is now not valid, and its problem names the end that Clockify
  has. The same holds when such an entry comes between the preview and the start, and for two rows of one file that
  differ only in their end. An add-on that was made from the shape needs the same change: see `existingEntries` in
  `src/lib/clockify.ts`.
- `required-fields-audit` remembers a deleted entry for four days. It forgot one after a day, so the last repeat of an old
  change, which Clockify documents 72 hours after the third, put the deleted entry back on the list. The guides name the
  four documented repeats instead of 24 hours.
- The `migration-kit` example says that an import or a final check is saved and starts by itself within an hour when its
  job cannot start at once. It said that it did not start, with an internal code.
- The deployment guide answers a customer who asks about one person, names the tables of jobs that can hold data about
  people, and says that D1 can restore deleted rows for 7 or 30 days.
- The recipe that ends forgotten timers stores Clockify's reason when Clockify refuses the stop, for example because the
  workspace requires a description. It dropped the reason, so the timer ran on each hour and nobody learned why.
- A press on a page button of the Add-on Studio keeps the keyboard's focus there. Each press made all buttons again, so the
  focus was lost. The buttons also no longer call themselves tabs, which they never were for the arrow keys.
- The Add-on Studio's texts for passed, failed and uncertain checks, and the reason why an add-on failed, can be read on a
  computer with a dark theme. Their colors were made for a white page and had a contrast below 4.5:1 on a dark one.
- The buttons in the rows of a table have different names for a screen reader. Each one was only "Remove", so a person
  could not hear which record it removes. The page script adds the text of the `rowHeader` cell: "Remove Acme". The
  visible text stays, and a table without a `rowHeader` column has the names of before.
- When the answer to an action is lost, a page says that the action may be done already and asks the person to check the
  result first. It said "try again", which could make a second record. The same text shows for a 502, 504 or 520 to 524
  of a proxy without a message. A page read that is lost still says "try again".
- The bar with the result of an action no longer hides the control that has the keyboard's focus. It stays at the lower edge
  of the page, and the browser took a control behind it for visible. `pageStyle` now keeps that strip free while the bar
  has text.
- The page script no longer sets `aria-busy` on a form that waits for its answer. "Working…" stands inside that form, and
  a screen reader may hold back the text of a busy element, so a person could hear nothing during a long action.
- The checks of a project with TypeScript 7 end with `E_SPEC_PEER`, which names the version and the command that installs
  TypeScript 6. Its package has no API for them, so `npm run spec:check` and `npm run verify` ended with a `TypeError`.
- `npm run deploy` makes no new `ADDON_KEY` for a D1 database that has installations. A Worker with a new name, or one
  that somebody had deleted, got a random key. The add-on then opened no stored token of its customers. The command
  now stops before the deploy and says how to go on. After it makes a random key, it says that only the Worker has it.
- `npm run deploy` finds a D1 database that exists while `wrangler.toml` still has the placeholder ID. `wrangler d1 info`
  took the placeholder for the ID, so the command tried to create the database again and stopped. When it creates one,
  it now says that the database has no jurisdiction, such as the EU, and that Cloudflare cannot add one later.
- `--ready` warns with `webhooks.bodies` when the add-on subscribes to a webhook event whose body no recording shows, such
  as `USER_UPDATED` or `TIME_OFF_REQUEST_UPDATED`. Every offline test of such an event uses a body that the emulator made
  up, and nothing said so. Read the record again from Clockify in the handler, and try the event in a real workspace.
- The faults "a delivery comes twice" and "a delivery comes late" of `checkInvariants` give each attempt a new idempotency
  key, as Clockify does. They kept the old key, so a handler that skips a key it has seen looked right in the tests, and
  did the work twice in Clockify.
- The trace of a rule that `checkInvariants` found broken says when the emulator sent no event for a change, or one that
  no recording shows, and why. Before, the rule failed without a reason when it waited for such an event.
- `--ready` said that the emulator had "a measured answer for each request" also when an answer came from the behaviour
  model of the Clockify SDK, which is no recording. `twin.refusals` now says that the emulator refused no request, and
  names the operations that it answered from the model or by inference in the runtime checks, such as
  `projects.setMembers`. Try those in a real workspace. The check still passes. `refusalLog().inferred` gives a test of
  your own the same list.
- `onError` hears why signed requests are refused. A wrong public key, or a manifest key other than the registered one,
  made each page, webhook and installation answer a bare 401, and no log line said so. The add-on now reports the cause,
  once an hour for each cause and never with the token. A token that is too old and a text that is no token stay
  unreported. A signed webhook whose token is not the stored one is reported each time. The page says that the session
  "expired or could not be checked", because it said "expired" for both.
- A button, a form or a page turn says that the add-on is not active in the workspace. The page script said "You do not
  have access to this action.", so people asked for a right that they had. A member who presses a button for admins reads
  "Only an owner or admin of the workspace can use this.", and a page for admins has the same sentence. Migration: run
  `npm run answers` and read what changed.
- An `onError` that rejects no longer stops a Node add-on. An alert to a service that was down was an unhandled
  rejection, which ends the process. Now one redacted line has the error and the reason why `onError` failed. The same
  line comes when `onError` throws, where nothing was logged before. An `observe` that rejects stopped the process too;
  `onError` now hears it.
- When a view, an action, a link or its form fails in the add-on itself after a write or a started job, the answer says
  so: "The add-on failed before it finished. 1 change is already saved in Clockify. Check Clockify before you try again."
  It was a bare 500, and the page asked the person to try again, which can make the record twice.
- The log line of a Clockify call that timed out says so. With a Clockify SDK that puts the call on its errors, the line
  of a timeout or a lost connection also has the method and the path, such as `GET /workspaces/{workspaceId}/tags`.
- The step in the `workflow/invariants.ts` that `create-clockify-addon` writes returns when nobody is free. It acted
  as the installing user then.
- The guide says that a job of the installation runs after `startTwin` has returned, and that `twin.addPerson` sends
  no webhook.
- `checkInvariants` tried a refused message in one world only. A job that stops at a refusal on some days, or in some
  time zones, passed with 20 runs and failed when its seed ran alone. Each seed now tries it. Migration: note the result
  of each message, and go on with the next one.
- `checkInvariants` passed when the emulator refused each request of an operation, so no rule had seen what the add-on
  does with an answer. It now fails, and `report.unanswered` names the operations. An operation with one answer stays
  a warning, and a reason in `untriedWrites` is enough for a write. Migration: give the record or the parameter that the
  message names. A step adds a complete person with `world.addPerson`.
- The rule of `checkInvariants` that a page shows names and no IDs also holds for a record that somebody deleted. The
  page of an add-on that keeps only the ID of a client showed that ID, and the suite passed. Migration: store the name
  beside the ID, or give the reason in `showsIds`.
- The default fault "the requests of one record fail" also takes a read with POST whose body names one record, such as
  `reports.summary` for one project. A job that stopped there at the first error passed. Migration: go over the records
  with `forEachRecord`.
- `world.action` of an invariant step with `{ user: undefined }` ran as the installing user, with the rights of an
  admin. It now throws. Migration: `world.random.pick(world.people())` gives nobody when everybody has a running timer.
  Then return from the step.
- The worlds of `npm run ready`, of `npm run answers` and of `checkInvariants` have time off for half days, for hours,
  twice on one day, and for the same hours on three days, none of it on a weekend, where Clockify refuses it. An add-on
  that takes each request for whole days shows it there.
- A step can add a complete person with `world.addPerson({ name })`.
- `checkInvariants` keeps `settings.weekStart` and the week start of the installing user that the option `emulator`
  gives. It put the drawn ones there without a word.
- `checkInvariants` starts near the clock changes of the time zone that the suite holds, and no longer near those of
  the zone that the seed would have drawn.
- `checkInvariants` calls the `onError` of its option `env`, as `openTwin` does.
- The report of `checkInvariants` about `jobs.progress` names the simplest world that still fails and the parts that
  it needs. It named the world of the run and said that it needs no part.
- A right add-on that uses `approvals` failed in `checkInvariants` when the seed drew a week that starts on Sunday, or
  when the installing user moved after an approval request, because the emulator has no recording of either. No run
  draws them for such an add-on now.
- A right add-on that deletes or shortens a new entry failed in the default step "a person splits an entry", and a
  default step that edits an entry removed its task. The first is left out for such an entry, and the second keeps the
  task.
- `timeEntrySteps` let a person who has left change an entry, which ended the run.
- `checkInvariants` and `openTwin` ended with a `TypeError` for an error whose `cause` is `null`.
- The lists `projects`, `clients`, `tasks` and `tags` of `world.clock.state` have types: `InvariantProject`,
  `InvariantClient`, `InvariantTask` and `InvariantTag`. `InvariantExpense` has `fileId`.
- `outsideReceiver` of `/testing` takes one `Response` as the answer to several calls. An answer that it cannot send,
  such as one with the status 99, is now in `errors`; the test only saw a lost connection.
- `twin.addPerson` gave the ID of a removed person to the next one.
- `everyAnswer` of `/testing` ended with a `SyntaxError` for a text that has the time of the run between two commas,
  such as a CSV line.
- `everyAnswer` of `/testing` broke a sentence of a page where its source had a line break, so a formatter changed the
  recorded answers. It now holds the lines that a browser shows. Migration: recorded answers can change once. Run
  `npm run answers`, and read what changed.
- The workspace of `npm run ready` and of the generated end-to-end test has 51 expenses for an add-on that lists them:
  of three people, one of whom left, small and large, with and without a receipt, a note and a project, in a category
  with a price for each unit and in one without. Before, it had none, and ready skipped the forms and the names of an
  expense page with sentences that were false for it.
- Each invoice of that workspace can be opened. `invoices.get` answered 501 for all 51 of them, so an add-on that
  lists invoices and reads one failed there.
- The code that the handler stub, `--check` and `E_PARTIAL_UPDATE` show for `customFields.updateForProject` erased the
  default value of the field in the project: it read the value from the custom field, which has none. It now reads the
  project's row in `projectDefaultValues`.
- `E_PARTIAL_UPDATE` about the `assigneeIds` or `userGroupIds` of a task told an add-on that took the last person off
  a task to send what it already sent: `taskUpdate` leaves an empty list out of the body. The text now gives the body
  that clears the list and passes the check.
- The page script gives typed text back only to the form of the same record. After an action or a new choice, a form with
  the same ID could be for another record: it showed the text of the first one, and Save wrote it there. The script
  compares the action and the hidden fields of the form.
- A person can choose nothing in an optional dropdown with up to 7 options. It shows radio buttons, and now has one for
  "None", as the select list of a longer one has. Set `required: true` when the field always needs a value.
- A choice that still loads is no longer lost when a person makes the next one or presses a page button.
- An error that the page draws beside a field with `errors` of `form()` stays after the form was sent.
- A Worker answers again after a client left during its start-up. The start-up belonged to that request and ended with it,
  so each later request of the isolate, webhooks included, got 503. It now goes on after the client left, and one that
  failed is started again.
- A PostgreSQL connection that drops no longer ends the Node process. A restart of the database, or a proxy that cut the
  connection, stopped the add-on with "Unhandled 'error' event", with all requests and jobs in it. A statement that runs
  now fails and the next one gets a new connection. `serve()` with `DATABASE_URL` reports a lost idle connection to
  `onError`. An application that gives its own `pool` still listens to `error` on it, as `pg` asks.
- A handler that returns a Fetch `Response` with several cookies sends all of them. Only the last one arrived. The local
  host, the studio and the tunnel of `create-clockify-addon` pass all of them on too.
- `rows()` of a projection leaves out a field of `where` whose value is `undefined`, such as an optional filter that nobody
  chose. It returned no rows, so the page said that there were no entries. `null` still asks for the entries without one.
- A person who may not see the time off of another person reads that Clockify does not give access, not "Your session
  expired. Open the page again.", which helped nobody. `forEachRecord` no longer stops after five such people.
- A change of a rate that a setting of the workspace blocks says that Clockify does not give access. It named the plan of
  the workspace and sent the person to its owner, although the plan had the feature.
- The error log and `onError` name Clockify only for a failure of Clockify. When a calendar, a chat or a bank answered with
  an error, or a webhook or a job threw the kit's own `HttpError`, the line said "Clockify request failed". An `HttpError`
  now shows its own text, and another error with a status says "A request failed (HTTP 503).".
- The error log names each error that one error collects. A refused connection to a host name with two addresses, such as
  PostgreSQL at `localhost`, was only "[redacted]".
- The Express adapter gives a handler the query of the address, as the other adapters do. With Express 4, or the extended
  query parser of Express 5, `f[status]=open` and more than 20 values of one name arrived as "[object Object]". A change
  that a middleware makes to `req.query` no longer reaches the handler when the address has a query. Migration: make
  such a change in `req.url` too.
- `ClockifyAddonClient` works in Cloudflare Workers without a `fetch` option. Each call failed there with
  "Illegal invocation", and no request left the Worker.
- The `signal` of `ClockifyAddonClient` and of its `request()` also ends the body that the caller reads. A connection that
  stalled in the middle of an answer held the caller past the deadline. Migration: pass a real `AbortSignal`, as for
  `fetch`. An object that only looks like one is refused.
- The start of an add-on no longer reads every job that has finished. On D1 a start with 10,000 of them cost 180 queries,
  and with 63,000 the Worker answered 503 to everything. The queries of a start count towards the 850 of its invocation.
- On D1, `ctx.storage`, `ctx.secrets`, `ctx.links`, `ctx.db`, `ctx.store` and the reads of `ctx.jobs` in a job stop the run
  after 850 queries, as `ctx.fence` does. A job with many such calls used up the 1,000 queries of the invocation, so in
  every check the jobs of all other installations failed too. A stopped run can still send 20 queries, to store how far it
  came.
- A run whose handler catches the error of `ctx.processRow`, `ctx.fencedAtomic`, `ctx.fence` or `ctx.sleep` after a
  shutdown, a lost lease or a disabled installation ends as `interrupted` with that reason. It was stored as `succeeded`,
  although the rows after the stop were not done.
- A lifecycle call whose hook throws gives a `lifecycle` event with the status 500 and counts in `metrics().lifecycle`.
- An action whose `body` declares a `string[]` gets the items of a list with several items as they were sent. An item with
  a comma, such as "Paris, France", came as two. A list with one item is still cut at its commas, because a text box sends
  one, so give a multiple choice IDs as its values.
- `planImport` no longer takes the next event of a series for the new place of a cancelled one when it knows only one event
  on each side and a person changed or deleted the entry. The next event was never booked. It is in `held` now, until a
  later run can tell.
- `dayOff` counts approved leave in hours that starts or ends on the day of a clock change by the hours on the clock. It
  counted an hour too little or too much on each day of that leave, so somebody on leave could count as at work.
- `replayWebhooks` answers `failed` and keeps the delivery when the handler refuses it with a 4xx, such as 429. Before, the
  outcome was `done` and the event was lost. A repeat from Clockify that gets a 4xx keeps it listed too.
- The reason of `ctx.deliver`, the error of `ctx.outside.<id>.fetch` and `problem` no longer repeat a typed address that is
  not a URL. A chat webhook that somebody pasted without its `https://` came back with its token.
- The start of an add-on no longer deletes rows whose `workspace_id` is `NULL`, such as defaults for all workspaces that a
  migration wrote.
- An add-on with a full-text (FTS5) table that has a `workspace_id` column installs, and its uninstall deletes the rows of
  the workspace. Before, `INSTALLED` answered 500 and an uninstall left the rows in every table.
- An install migration runs once for an installation when several processes or Worker isolates start together. Before,
  each of them ran it, so a migration that converts a stored value could convert it twice.
- SQLite: `db.run` no longer runs inside the transaction of another caller. When two loops of one handler wrote side by
  side and a batch of one failed, a write of the other was rolled back too, although it had been answered. A second
  connection of the process waits for its turn and does not fail with "database is locked".
- A component or hosted settings page that returns `` html`...` `` shows in Clockify. It was sent with
  `frame-ancestors 'none'`, so the browser refused to frame it, although the reference lists this answer.
- `serve` reads the address to listen on from `LISTEN_HOST` (default `127.0.0.1`), and the Dockerfile of
  `--workflow preview` sets it to `0.0.0.0`. Before, no published port of that container reached the add-on.
- `writeOnce` calls `beforeResend` also before it sends again a request that never left the add-on, as the production
  guide says. A job that lost its lease in that pause sent the write.
- `checkInvariants` gives the drawn week start to the member profile of the installing user, and `users.list` keeps
  `MONDAY`, as Clockify answers (recorded). A suite failed the job that read `memberProfiles.get` and passed the one that
  read `users.list`, which is wrong for everybody whose week starts on another day.
- `E_SPEC_SCHEMA` for a wrong ID prints the pattern of the ID, and the spec reference shows each pattern that differs.
- The Worker preview of `--workflow preview` leaves the deployed Worker as it is. Its commands list the secrets first, and
  each command that sets one says to run it only if the list does not name it. Before, they told the developer to set
  `ADDON_KEY` again, and the stored tokens of the deployed Worker became unreadable. The upload command gives the preview its own address. Before, a blocker asked
  for it in the project's `wrangler.toml`, and the next `npm run deploy` took it for the address of the Worker. A project
  with `CLOCKIFY_PARENT_ORIGIN` or `DEVELOPER_MODE` under `[vars]` gets one value for each, where wrangler refused the file.
- The Docker preview of a Node add-on answers on its published port. `serve` listened on 127.0.0.1 of the container, which
  Docker does not reach. `serve` reads its listen address from `LISTEN_HOST`, which the Dockerfile of
  `--workflow preview` sets to 0.0.0.0. The default stays 127.0.0.1. A variable of an add-on cannot have this name.
- `--workflow propose` formats `workflow/request.md`, as it does the invariants. Before, `npm run format` changed an untidy
  request after the approval, and a person had to approve the same words again.
- The settings form of Add-on Studio shows the values that the add-on has stored, also after a restart, a change of the
  role or a reload of the page. Before, it showed the defaults or the values of the session before, and saving one field
  wrote the others too. The form takes a fraction such as 7.5. It keeps a stored secret that it does not show.
- The webhook examples of Add-on Studio are about a record of its workspace, so a handler that reads the record finds it.
  Before, Send gave a correct add-on a 500, or tested nothing.
- The local host and Add-on Studio have no limit of requests in one second. The twin's clock stands still there, so the
  51st request of a session got a 429, and so did each one after it, until the host started again.
- The local host and the Studio show an add-on page at `/pto`, `/locations` or `/screenshots`. Before, the emulator took
  these paths, and `--host` reported 200 for a page whose screenshot showed a 403.
- After an uninstall and a new installation, `state()` of the local host and the Studio's stored state show the new
  installation. Before, they said that nothing is installed.
- `startLocalHost` closes its server and gives `fetch` back when the add-on does not compile, so a test run ends and shows
  the error. The first screenshots taken in parallel share one Chrome. Before, the second one stayed open after `close()`,
  and the process did not end. `page()` opens the page also while `url()` or `screenshot()` signs a URL. Before, it could
  answer an empty 204.
- `create-clockify-addon --tunnel` no longer says that the new add-on is live while an older process of it answers. It
  refuses a port that is in use, and it stops at once when the add-on or cloudflared ends during the start. When a signal
  such as SIGKILL ends one of them, the command closes the rest and names the signal. Before, it waited forever, and
  Ctrl+C did not end it. SIGTERM during the start stops the add-on and cloudflared too. An account without a tunnel gets
  the command that makes one, not a `TypeError`. `startAddonTunnel` takes a `signal`, and `stopped` also gives the signal
  that ended the process.
- The advice of `E_DECISION_CONTRADICTED` for `period.weekStart` and the recipe `local-time.md` take the week start of a
  person from `memberProfiles.get`. `users.list`, which they named for a job, says `MONDAY` for everybody.
- A repeated delivery has a new idempotency key, as Clockify sends it. "Send again" in the Studio and `repeatWebhooks` of
  the invariants kept the old key, so a handler that drops a key that it has seen looked right. Migration: where a rule
  fails now, find a repeat by its record and not by its key.
- `--workflow start` takes `--json`, as the help says.
- `npm run spec:check` and step 1 of `--workflow verify` refuse a changed `verify:steps`, `format:check` or `planted`
  again, and regeneration restores them. `verify` starts `verify:steps` from code, which the check did not follow.
- The recipe `send-message.md` sends every message. Its job read one page of 100 stored messages, and the delivered ones
  stay in it: an add-on with a message for each of 150 people sent 100, and never the rest. A copy of
  `src/handlers/jobs.summary.ts` needs the same loop over `next`.
- A page that cannot show says why. Somebody whose token expired, who is no admin, or whose add-on is not active saw raw
  JSON or an empty frame. A page opened in Clockify now shows one sentence, with the same status. A request of the
  page's script still gets JSON.
- A long name no longer pushes a page of the kit wider than its frame, and a table column keeps at most 24em. A field
  with an error has its red border, the text of an empty field has enough contrast in the dark theme, a `rowPart` list
  says "Loading…" while its next page loads, and headings keep their order in size.
- Two dropdowns with different `labels` in one list of fields compile.
- A lifecycle route refuses the token of a page. Clockify signs all tokens of an add-on with one key and puts the token
  of a page into its address, so each member who opened a page could send `SETTINGS_UPDATED`, `STATUS_CHANGED`, `DELETED`
  or `INSTALLED` with it: change the settings of the admins, or remove the installation with its data.
  `verifyClockifyLifecycleRequest` and every route that uses it now answer 401 to a token with a `workspaceRole`. Update
  each add-on that runs an earlier version.
- The log line of an error keeps only the host of an address outside Clockify (`https://hooks.slack.com/…`). The path of a
  chat webhook or of a private calendar is a secret, and an error text of the add-on could bring it into the log.
- A page gives a file. When an action of a form or a submit of a link page answers with `csv(…, { filename })`, or with
  bytes and `content-disposition: attachment`, the page script saves the file and keeps the choices of the form. Before, the
  page showed the whole file as the message of the action, and no link could fetch it, because a link cannot send the page
  credential.
- The stub of a handler with `invoiceItems.import` says on whose clock Clockify reads the range. An add-on that sent the
  instants of a local month put hours of the month before or after on the invoice, for a user outside UTC.
- `E_FIRST_PAGE` gives the call that reads a whole list of invoices, expenses or time off. Their rows stand inside an
  object, so `listAll` alone does not take them, and the advice was to write a loop. `view-action.md` shows the call too.
- `csv` takes a `filename` with letters such as `ć` or `Ж`. Before, the answer failed, because a header cannot hold them.
- A start names everything that is missing or wrong. Before, it stopped at the first variable, so a new project needed a
  start for each of them. The `.env` of "Getting started" missed `DEVELOPER_MODE=true`. `codec` of `serve` and `worker`
  also takes a function, which runs with these checks. A project gets it with a new `src/index.ts`:
  `codec: () => tokenCodec(process.env.ADDON_KEY)`. White space around `ADDON_KEY`, such as the line break of a file, is no
  part of the key, as in `ADDON_KEY_NEW`.
- `create-clockify-addon --check` refuses a time that is text and becomes a number with `+` or `Number`, such as
  `ctx.now() < +clockHourIn(day, 15, zone)`, with `E_TIME_TEXT`. The type check accepts it, the result is `NaN`, and each
  comparison with it is false. `propose` refuses it in `workflow/invariants.ts`, where such a rule never fails.
  Migration: write `Date.parse(text)`. A variable that gets another text before the use, as in
  `let hour = start; hour = hour.slice(11, 13); Number(hour)`, is no finding.
- `ctx.storage.put` takes a value whose type is an `interface`. Before, TypeScript refused it as
  `JsonValue`, and its message did not name the way out. A Date, a function or `undefined` in the value is refused as before.
- `--workflow propose` lists the open questions in two groups: those for the requester, and those with a usual value that
  the author may take. Before, it told the author to ask all of them.
- `npm run local:new` reads the file of `--spec` and of `--request @file` from the folder where you run it. Before, it
  looked in the new project.
- `--ready` has the check `requests.limited`. It fails a settings event, a webhook or an action that waits in a loop of its
  own while Clockify refuses its write for the rate limit. Such an add-on passed every check, and its answer came after
  up to 63 s, when Clockify no longer waits. Start a job, and send the write there with `writeOnce`.
- `checkInvariants` fails when no run sent anything to an outside service that the spec gives data to. A job that never
  sends, for example because it compares the weekday with a word that no day has, passed. Add a step after which a
  message is due, or give the reason: `untriedWrites: { "outside.mail request": "<reason>" }`. A suite without
  `invariants`, or one that gives the add-on a receiver of its own, is not asked.
- `checkInvariants` fails a job that stops at a refused message also when another run beside it sends the other messages.
- `E_MESSAGE_ID` reports an ID with the time or a random part that the code stores only after the send. A run that stops
  between the two sends the message again under another ID. It finds such an ID also when the time has a name of its own
  (`const at = ctx.now(); const id = `report-${at}`;`), and when a function of the handler sends or stores it: the place of
  its calls counts, not its place in the text.
- `pages.outage` also fails a page that hides a failure of Clockify and shows the time, a number or an ID that changes on
  each request.
- `E_OUTSIDE_UNDECLARED` reports a program or a connection that comes from a `require` of the add-on's own, such as
  `createRequire(import.meta.url)("node:child_process")`.
- `calendar-import` offers no second entry for an event that waits for the person after its series moved into other weeks.
- `jobs.people` of `--ready` starts the jobs at 09:00 UTC of each day first, and goes on with the next hour when a run sends
  more queries than ever before. Before, the 30 seconds could end before the busiest hour. The check warns when they end
  before the seventh day. That stood in a line with `pass`. The part with 2,000 people starts a job at the hour of the week
  at which it sent the most queries, so it also warns about a weekly report. Before, such a job had nothing to do in that
  run, and passed.
- `--deploy` warns when nobody has approved the proposal, as `--ready` does.
- `updates.kept` of `--ready` also looks at the updates of a job or an action that got a form value which the check
  made up. Before, an Apply button after a preview could reset the project of each entry, and the report said that the
  add-on sent no update.
- `npm run deploy` reads `[vars]` in `wrangler.toml` as a person writes it: with single quotes, indented lines and
  comments. Before, such values counted as missing, so a production add-on went out in developer mode with another
  address. It refuses before its first change when it cannot read a value, and says when it deploys for a developer
  workspace.
- A project that starts from a request alone names a command for the shapes that works in a checkout of the kit:
  `npm run local:new`. Before, it named an `npx` command for packages that npm does not have.
- `npm run spec:check -- --strict`, and so `npm run verify`, fails when an operation needs a higher plan than
  `minimalSubscriptionPlan`. Before, only `npm run ready` said so.
- `source.logging` finds a log call that goes over more than one line, and `source.hosts` accepts the addresses of the
  documentation and the help pages of Clockify.
- A command of a project that is stuck in a loop ends: `verify`, `planted` and `ready` kill a child that still runs 5
  seconds after its time limit, after a stop or after Ctrl-C.
- The check of the queries sees a statement that names `workspace_id` without limiting it: in `ORDER BY`, `GROUP BY`
  or `RETURNING`, in a join of two tables, and in `INSERT … SELECT`.
- `E_EXPENSE_UNITS` finds a value times 100 also when the 100 is a constant with a name, and behind a unary plus,
  `toFixed`, `parseFloat`, `Math.max` and `Math.min`.
- The planted bugs are judged by more of what an add-on does: `npm run planted` tells two records in the path of a
  write apart, sees the messages to outside services, and leaves the kit its count of the queries of D1.
- The strict check no longer takes the `timeZone` of a `WorkingPerson`, or of another object that the add-on fills,
  for the time zone of the viewer.
- `routes.success` counts a success for the route that answered it: a route with `:id` no longer passes through
  another one, such as `/api/notes/new`, that fits its path.
- `npm run ready` warns about a job that starts every 15 minutes or more often and asks Clockify more than twice for
  each of 300 people (`jobs.requests`).
- The proposal names `projections.<name>` when the installation starts the job of a projection. Before, it named
  `jobs.projection.<name>`, which no spec has.
- `pages.outage` of `npm run ready` opens the links and feeds that the add-on made too, and warns about a page or view
  with `uses` that did not call Clockify while it failed. `components.managers` is new: a page for everyone that
  answers an error only to a team manager fails.
- The generated end-to-end test of a Worker with D1 waits for the job of an action before the next action, as the one
  for Node does. Before, it failed for a correct add-on with two buttons whose jobs share one open run.
- The generated end-to-end test and `components.access` say what a page for everyone has to do when only some people
  can use it: answer 200, and name them in the page.
- The advice for `period.weekStart` in a job or a webhook handler names `memberProfiles.get`. The settings in
  `users.list`, which it named before, say `MONDAY` for everybody.
- The decision `people.viewers` has the answer `owner`: the owner of the workspace alone, and an admin is refused.
  `decisions.tested` asks for a test with an admin then.
- The local host waits for the jobs that an event started before it reports the event, and `--host` waits for all of
  them before it uninstalls. So an error of a job no longer counts for the next event, or gets lost. `host.settled()`
  does the same in a test.
- `checkInvariants` no longer blames a job that makes one total of all people and stops when the requests of one of them
  fail. A total without this person would be wrong.
- `ctx.deliver` reads the messages that wait with one query for many. Before, 850 messages to addresses that fail used up
  the queries that one run on D1 may send, and the other messages waited for up to 33 hours.
- `--ready` always says why it ends. A check that breaks is a failed line with its error, and the other checks stay. The
  check of the planted bugs tries again when it cannot delete a folder in which a process still writes.
- `dayOff` counts a night of time off, which Clockify takes only as two requests in hours, for the day on which it begins.
  It reads the working time of a person only when that person has time off on the day, so a form such as `P1D` no longer
  throws for the others. `approval-nudges` leaves out only the person with such a time. Before, nobody got a reminder.
- `scheduledWeek` does not count a run as failed when the emulator has no recorded answer for its request (HTTP 501) and no
  other job ran at that time. The line of the job says that the run was not tested, and names the request.
- `E_OUTSIDE_UNDECLARED` sees a program that the code starts with `node:child_process`, such as `curl`. When the program
  sends nothing, write `// raw-program: <reason>` above the call.
- The CSV files of `data-feeds` and `scheduled-export` come from `csv()` of the kit, so one rule decides which text gets an
  apostrophe. Their lines end with a line feed alone, as those of `csv()` do.
- The shape `team-report` shows the client beside a project name that two projects share, also when only one of them has
  time in the range. It asks for `projects.list`, and so for the scope `PROJECT_READ`.
- The shape `team-report` reads a report of more than one page again when somebody saves or deletes an entry between two
  pages. It left out or repeated an entry then, and the totals were wrong. After three reads it asks the person to press
  Show again. A person who is missing from the user list has the name that the report gives, not an ID.
- The shape `bulk-fix` gives the real reason when a fix does not start, such as too many jobs of other workspaces. It
  always said "Another fix runs." Its page says that entries of limited accounts can be missing, as Clockify documents
  for its list of people.
- The shape `scheduled-export` writes hours with six decimals in place of two, so the sum of a file is right for entries
  of some minutes. The help of Days says to fetch at least one day more than the interval. A new address of a feed whose
  admin left says that it gives no data. When Clockify does not answer, the old address stays. The page says that
  entries of limited accounts can be missing.
- The example workspace-doctor no longer says that the rate changed for time on a task when the workspace has task
  rates. It cannot read the rate of a task, so it says that the current rate is not known. Without dates, a question is
  about the last seven days in the member's time zone. It took today from UTC, so a member in Auckland missed the
  morning.
- The example data-feeds says when a new address of a feed gives no data, because the admin who made the feed is not an
  admin any more. The action asks for `users.list`, which the add-on uses already, before it stops the old address.
- The example weekly-report asks for the ID of a project when a saved project was renamed and another one has its old
  name now, or when two saved projects have one name. It kept the wrong project or refused its own form. When Clockify
  does not let the job read the workspace, the page says so. Migration 3 adds the column `read_problem`.
- The example time-ledger says on its page when the last read of all entries did not finish, so that the total can be
  incomplete, and names a minimum above 0. The page takes the minimum from the settings that the kit stores for the
  installation. Its own copy could keep the value of an installation that was removed while the server was down.
- The example csv-time-import and the shape `import` always send `billable`: the value of the row, or the setting of its
  project when the cell is empty. They left it out then, and Clockify made each such entry non-billable. The preview has
  a column Billable.
- The shape `threshold-alert` sends an alert again when an admin changes the limit of a project in the same month. The
  page says when the last check failed and that the time of limited accounts can be missing, and leaves out the limit of
  a deleted project. `scheduled-job.md` says how a page tells a failed job from one that found nothing. An add-on that has the table needs a migration: its UNIQUE
  constraint now includes `limit_ms`.
- The advice of `E_BARE_WRITE` names the `read` of `writeOnce` for a write that does not name its record, such as
  `invoiceItems.delete`. Without it, `writeOnce` gives up after one refusal for the rate limit.
- `npm run ready` no longer takes the word "since" in the title of a test for a test of the first day of a new rate
  (`money.rateSince`). Such a test sets the `since` of a rate.
- The recipe `import-job.md` and `examples/migration-kit` no longer make a second entry when the answer to a create is lost
  and a person edits the entry before the next run. The recipe leaves the event out and counts it as `unresolved` in each
  run. The migration imports the other rows, then stops with `ENTRY_EDITED` and names the row.
- The example retainer-pace no longer shows the used amount of the last month beside the hours of a new month. Until the
  next reconciliation, a new period shows only its budget. The column Period names the last day of the period, not the
  day after it. Migration 4 stores the period of each amount.
- The example migration-kit goes on with an import in the project that it created itself. After a stop, it refused its own
  project with `PROJECT_NAME_TAKEN`, and the import could not end.
- The final check of the example migration-kit also compares the rows of a project that was archived or deleted and of a
  person who left since the import. It passed without them.
- The example migration-kit keeps the project choices of the admin when the source is read again, imports a row with rate
  0 as not billable, names billable rows without a project as the blocker `RATE_PROJECT`, and names on its page the rows
  that the read left out. Its Harvest form takes a first and a last day, for an account with more than 20,000 entries.
- The example csv-time-import and the shape `import` stop when no row of a page of 20 gets an answer or each gets a 5xx.
  Before, the job sent the rest of the file into the outage, and Start never sent those rows. Now they wait, and Start
  sends them. The page says how to import the unknown rows that Clockify does not have: preview the same file again.
- The example csv-time-import and the shape `import` show the HTTP status of Clockify's answer as the problem of an unknown
  row. For a 400 they name a required custom field as a possible reason. The README says that the import does not fill
  custom fields.
- The example data-feeds names the unit of a money line `hundredths`, not `money`, and its form says that 20000 USD is
  200.00 USD. The values stay the same. The layout number is 3: a report that filters on the unit `money` needs the new word.
- The example data-feeds refuses a feed over the last days when From or Through has a day. It dropped the two days without
  a word.
- The examples required-fields-audit and required-fields-audit-pg say when the last backfill finished, or that none has
  finished yet: a failed one looked like one that found nothing. The page tells the admin to run it again after a project,
  task or tag is deleted. The sidebar says "No checked entry of yours", because it knows only the entries that it checked.
- The example retainer-pace says on its page and in its README that its amounts are for unrounded time when the workspace
  rounds the time in reports. The hours beside them are rounded.
- `approval-nudges` takes a week with expenses and no time for no timesheet. Clockify makes a request of the type
  `TIMESHEET_AND_EXPENSE` for it, so the person got no reminder to submit time that they logged later, and the manager
  got one about a timesheet that did not exist.
- `approval-nudges` reads the scopes that Slack names for a token. When one that it needs is missing, the form refuses
  the token and names the scope. Before, it saved the token, and every reminder failed later.
- `approval-payroll` reopens a week whose time changed while an export was under way that the payroll system then
  refused, lost or did not take. Before, the week stayed locked: it was never exported, and the page told the payroll
  officer to correct it in a payroll system that did not have it.
- `approval-payroll` tells two people with the same name apart in the lines of a week, by their email address. The
  export keeps the plain name.
- `budget-alerts` no longer counts work that is planned for later today. The hourly recompute read the report up to the
  end of the day, so an entry in the evening could send an alert in the morning.
- `budget-alerts` shows when the last recompute succeeded, and says so when none has succeeded for two hours. Before,
  the tab showed old numbers as the present ones.
- `client-approval` does not approve a request that also holds expenses. No client sees them on the link page, so the
  add-on records the decision, and a manager approves the request in Clockify. Before, the approval of the time approved
  the expenses too.
- `client-approval` applies an approval also after an admin cleared the name of the approver. The settings page says what
  a change does to timesheets that wait already.
- The link page of `client-approval` says that each line is rounded on its own when an entry has seconds. Before, a
  client saw lines that did not add up to the total.
- `calendar-import` gives the true reason when an entry goes because the person no longer works on its day, or because
  the event has no length any more. It said that the calendar does not have the event, or moved the entry to another day
  of the event.
- `calendar-import` remembers that a person has an equal entry of their own for an event. The event gets no second entry
  when it moves or when the person corrects the entry. The page says so, and **Bring in** offers the event again.
- The plan of `calendar-import` names the task of each entry. Before, a change of the task had the same text before and
  after.
- `client-rates` gives a project that gets its first client the rate from the typed day. Before, the rate counted only
  from the moment when the project got the client, and no later save reached its earlier hours. The form says that a
  rate counts from the move at the earliest on a project that came from another client.
- `client-rates` no longer promises "The client's rate comes within an hour." for a person who left. The row and the
  answer say that the rate waits until the person is active again.
- The log and the missing rates of `client-rates` have the column "Client now", because two clients can have projects
  with the same name.
- The page and the README of `client-rates` say that a task's own rate comes before the client's while the workspace
  uses task rates. The README also says that Clockify takes the rates of a template over to a new project. It called both
  unknown.
- The example csv-time-import and the shape `import` store a preview on D1 also when the file has 12 rows or more. One
  statement had up to 900 values, and D1 takes at most 100.
- The example csv-time-import and the shape `import` send a tag once when a row of the file names it twice. The README says
  that a time that the clock change repeats is the first of the two.
- `workspaceCurrency` from `/define` gives an empty text when the workspace names no currency. It said "USD", which nobody
  had set. Show the plain number then: `Intl.NumberFormat` throws for an empty currency code. Its text and the one of `billableAmount` no longer say that every amount is in the currency of the workspace: a
  client can have its own, so keep one total for each `hourlyRate.currency`. `view-action.md` says so too.
- `csv()` from `/define` puts an apostrophe before a text that starts with `=`, `+`, `-`, `@`, a tab or a carriage return.
  A spreadsheet ran such a text as a formula, and any user can write one as the description of an entry. Numbers stay as
  they are: pass an amount as a number, because the text `"-5.00"` gets the apostrophe too.
- The import job of the recipe `import-job.md` knows its own change again when the answer of an update or a delete was
  lost, or when the job stopped before it stored the result. Before, it took the change for one of the person: the entry
  no longer followed its event, and a deleted one never came back. The job now stores what each write leaves behind in a
  column `sending` before it sends the write, and the next run compares. `updated` and `removed` count only the changes
  that Clockify applied. An add-on that has the old table needs a migration: `sending TEXT` is new, and a create without
  an answer has an empty `entry_id` and its content in `sending`.
- `--workflow propose` prints a command that shows one open question of `workflow/PROPOSAL.md`, with its options and the
  spec edit that answers it. The whole file can have 20 KB, and an agent often sees only the start of an output.
- `--spec` and `--regenerate` write `tests/invariants.test.ts` when the project has `workflow/invariants.ts`. Only
  `--workflow generate` and `--shape` did, so the rules of another project never ran, and `--ready` said that it had none.
  An existing test stays as it is. `--ready` warns when the rules file has no rule yet.
- `--workflow start` refuses a key or a name that a spec cannot have, before it writes a file. It wrote the project, and the
  next step refused it.
- `twin.finished("typo")` says that no job has this subject ID, and names the IDs that there are. Before, it said that the
  job did not end in 2 hours.
- `writeOnce` reports a refusal at once. When Clockify says no, such as 403 "Access Denied", it returns `refused` with
  Clockify's `message` and the `statusCode`. Before, it waited 35 s for a change that could not come, and then returned
  `unresolved` without the message, as if Clockify could have applied the write. `stopTimer` does the same.
- `workflow/PROPOSAL.md` lists each rule, step and fault of the loaded invariants. It read them from the text of the file,
  so the person who approves did not see one that code makes, such as `...kinds.map((kind) => ({ name: … }))`.
- A request to the add-on that gets no answer in time names its path, the time and the Clockify request that it waited for.
  Before, a test with `sendComponent` and the other send functions of the emulator ended with `error: ''`.
- On Node before 22.21, and on 23.0 to 24.6, a write to Clockify could fail before it was sent, with "Cannot construct a
  Request with a Request object that has already been used", and `--ready` could end with "Body has already been
  consumed". There, a request or an answer loses its body when a copy of it is freed from memory. The kit and the
  creator now keep the copy as long as the original.
- `bridge.run` and `classifyClockifyFailure` return `forbidden` with the reason `plan` also when Clockify refuses with 400
  because of the workspace's plan, such as a report over 31 days on FREE. They returned `unavailable`, so a page told its
  user to write to the developer of the add-on.
- `--host` exits 1 when the handler of a declared event did not run, and `failures` in its report names each problem in
  a sentence. One delivered event used to be enough. Each time-off event asks for a day of its own, and each approval
  event submits a week of its own with an hour on a project, so all of them arrive in one run, in any order, and a
  handler can read the approval request that it hears of.
- The generated end-to-end test and `--ready` send an example of `TIME_ENTRY_SPLIT` with `taskId` and `tagIds`, as
  Clockify does. The paired SDK refuses the event without them, so an add-on that follows splits answered 400.
- The local host sends its time-off request as Clockify accepts it, with plain dates and the number of days. Before,
  `--trigger` with a time-off event or `BALANCE_UPDATED` failed with "Value for number of days is not allowed".
- `--ready`, `--workflow verify` and `--deploy` run the project's tests also when a `node --test` process calls
  them. Before, the tests inherited `NODE_TEST_CONTEXT`, skipped every file and passed.
- A job that calls Clockify right after an installation waits until Clockify accepts the new token. Clockify refuses the
  token with 401 and code 4017 until the add-on has answered `INSTALLED`, and accepts it 1 to 2 ms after the answer
  (measured on 2026-12-22 with two installations). The first pause is 100 ms, and the wait ends after a minute. Before,
  such a call failed the run. Every other 401 fails the call at once. A removed or disabled add-on ends the job. The wait
  takes no place among the running jobs. When Clockify sends `INSTALLED` again with another token, the run goes on with
  that token.
- The owner of an add-on now hears of a signed webhook whose body the kit refuses, because the SDK does not know its form
  or because it names another workspace. `onError` gets the error, and without `onError` it is a line in the log:
  `A signed NEW_TIME_ENTRY webhook was refused, and no handler ran: Invalid payload for NEW_TIME_ENTRY.`
  Clockify still gets 400 or 401 and, by its documentation, sends the same body again for up to 73 hours. Before, nobody
  heard of it.
- An installation goes on when an update of the add-on does not take a setting that it saved: a choice is gone, the type
  is another one, or `fractions` is gone. Handlers read the default of the new manifest there, and the other settings keep
  their values. `onError` hears of it once for each workspace and setting, with the reason and without the value, which
  can be a secret. The saved value stays, so it counts again when you take the change back. Before, every page, webhook
  and job of that installation failed with "Stored settings do not match the declaration." The proposal names such a
  setting under "Changes since the approval".
- `onError` gets a `SETTINGS_UPDATED` event that the add-on answers with 400, with the setting and the reason and without
  the value. An admin can save the other settings while an old value that the update does not take comes along. Before,
  Clockify got 400 for all of them and nobody heard of it.
- When Clockify refuses a call because the installation lacks a scope, the error that the kit reports names the scope.
- In a SQL store, `ctx.storage.put` with an `expectedRevision` above 0 no longer writes a key that does not exist, so a
  value that another request deleted does not come back. It returns `{ ok: false }`, as the memory store did.
- A page, view, action, link or feed that reads a whole list with `listAll` or `timeEntriesIn` says that Clockify's
  answer was not complete, when that is what stopped it. Before, it answered 500 without a reason.
- `ctx.clockify.scheduling.list` asks for assignments in the order of their ID when the request names no `sort-column`.
  Without a sort, Clockify gives equal assignments in another order on each page. So a read of more than one page, such as
  `listAll(ctx.clockify.scheduling.list, …)`, could give one assignment twice and leave another one out. To show them in
  another order, sort them after the read. A request that names a column keeps it.
- `time-ledger` installs without a call to Clockify. It needs the scope `WORKSPACE_READ` no more.
- Two processes that open the same new SQLite file at the same moment no longer fail with "database is locked". Both
  waited for the same doubling pauses, so they could refuse each other for the whole five seconds. The pauses are now
  random and at most 64 ms long.
- The hourly job of a projection goes on when Clockify refuses the entries of one person. Before, everybody
  after that person in the list kept old rows for as long as the refusal lasted.
- `time-ledger` and `approval-payroll`: the hourly job compares everybody else when the requests of one person
  fail. Before, it stopped at that person. In `approval-payroll`, a week that was sent also gets the answer of the
  payroll system then.
- The type `AddonSpec` of the creator has the fields that its schema has: `links`, `icon`, and `query` and `body` of a
  view or an action. The `value` of a text or link setting is optional, as in the schema.
- `client-approval` declared the plan FREE, but its approval operations need STANDARD. Its spec now says
  STANDARD. On a lower plan its page said that no timesheet waits.
- A person who sends a file that is too large now sees the reason. The Node adapter, the local host, the Studio and the
  tunnel read the rest of a refused request before they close the connection. Before, the connection was reset while the
  browser still sent the file, and the page could only say that the add-on did not answer. A refused request may go on
  sending for 30 seconds, with pauses of at most 5 seconds.
- `create-clockify-addon --check` and `--regenerate` know a file that an older generator wrote. The
  generator writes some files once (`src/index.ts`, `tests/twin.ts`, `tests/addon.e2e.test.ts`,
  handler stubs and others), and some scripts and dependencies. Before, an old one stayed and
  nothing said so. `clockifyAddon.generated` in `package.json` now records a digest of each. While a
  file still holds the generator's old text, `--check` fails with `E_GENERATED_DRIFT` and
  `--regenerate` replaces it. A file that you edited stays and the check passes; `--regenerate`
  prints a `kept` line once when the generator writes a newer version, and `generateFromSpec`
  returns these lines in `kept`. The record keeps the digest of the old text, so the check fails again
  when you undo the edit. `--regenerate` deletes an unedited file that the generator no longer
  writes. The check also fails when `.gitignore` or `.prettierignore` lacks a line of a newer
  generator. A file without a record gets its `kept` line at each regeneration. A change
  that Prettier can make is not an edit, in `src/generated/` too. The first check of an existing project fails until you run `--regenerate`, which adds the
  record.
- A declared `body` field that a form sends as one empty text counts as absent. An optional date or
  list that a person left empty answered 400.
- A `date` parameter with an impossible month, such as `2026-13-01`, answers 400. It answered with an
  empty 400 or 500 because the check itself failed.
- `required-fields-audit` and `required-fields-audit-pg`: a late or repeated deletion does not hide an entry that was
  restored. The add-on reads the entry and answers 503 while Clockify still returns it, so Clockify delivers again.
- `required-fields-audit` and `required-fields-audit-pg`: an entry that is deleted while the add-on reads it for an edit
  stays off the list.
- `required-fields-audit` and `required-fields-audit-pg`: a backfill reads an entry that the list did not show before it
  removes the entry, so an entry that moved to an earlier page stays. The backfill job uses `timeEntries.get`.
- `required-fields-audit` and `required-fields-audit-pg`: an entry that Clockify does not return yet is judged by the
  `tags` and `task` of its delivery, so a tag or a task that it has is not reported as missing.
- `required-fields-audit` and `required-fields-audit-pg`: a delivery that Clockify repeats after a backfill is not
  counted again, and does not list an entry again that the backfill found deleted.
- `csv-time-import`: a row whose entry came to Clockify after the preview is not added again. The import looks in Clockify
  again when it starts. Before, a file that was previewed while its own import ran was added twice by the next Start. An
  import that a stopped process left goes on before a newer one starts.
- `csv-time-import`: Start and Cancel act on the file whose rows the page shows. Before, Start ran the newest preview, also
  when another admin had made it after the page was opened. The page names the person who previewed each file.
- `client-approval` works when more than 1,000 timesheets wait for approval. Before, it read the first 1,000 only, so in a
  company of 2,000 people the webhook of each other timesheet failed and its links answered with an error. It now reads
  up to 10,000, the newest change first, so a new timesheet is on the first page. A decision about another timesheet during
  that read no longer ends a review: the list moved up, and the request on the edge of a page was taken for withdrawn.
- `client-approval`: every active client can get an approver. Before, the settings page listed the first 200 by name, and a
  timesheet with time for any other client could never be approved from links.
- `approval-nudges` sends up to 60 reminders in a run. Before, it sent 20, which is 720 in the three hours of a morning. In a
  company with more people than that in one time zone, the others got no reminder at all.
- `approval-payroll`: the hourly check asks once for the time of a person in weeks that follow one another. Before, it asked
  for each of the last 26 weeks: 52,000 requests in a company of 2,000 people, which is 22 minutes of each hour at the
  kit's 40 requests a second.
- `client-approval`: when Clockify's event about a decision comes before the answer to it, or when the answer is lost, the
  audit trail says that the decision is applied.
- `client-approval`: the link page says when Clockify did not take the decision. Before, the approver always read "You
  approved the timesheet." or "You rejected the timesheet.", for example also when a manager had decided a second
  earlier. Only the managers saw on the tab that the decision was not applied.
- `client-approval`: a list that Clockify sends in part closes no review. Before, a request that was missing from such a
  list counted as withdrawn, its link ended, and the approver could not decide. The settings page fails instead of
  showing only some of the clients.
- `approval-payroll`: the settings page lists every active person, and people with a duty who are no longer active. Before,
  it listed the first 200 people without saying so. Nobody after them could get a duty, and a save took away the duty of
  such a person. Two people with the same name now show their email address.
- `client-approval`: the audit trail names the manager who made a new link, or says that this person left the
  workspace. Before, it showed the ID of their Clockify user.
- `workspace-doctor`: the list of what the doctor read names each project. Before, it showed the ID.
- `data-feeds`: the page names the admin who defined a feed, or says that this person left the workspace. Before, it
  showed the ID of their Clockify user.
- `approval-payroll`: the page names the person who prepared, approved or confirmed a week. Before, it showed the ID of
  their Clockify user. After the update, an admin saves the settings once, so that the add-on knows the names.
- `migration-kit`: Start, Close and Save mapping act on the source whose rows the page shows. Before, Start imported the
  newest preview, also when another admin had made it from another file after the page was opened.
- `migration-kit`: the page shows how many rows of the running import are done. Before, it asked for the progress under
  another name than the import has, and showed nothing.
- `migration-kit`: a CSV row with a time that does not exist is left out and named. Before, 30 February became 2 March,
  09:75 became 10:15, a time that the clock change skips moved by an hour, and a month 13 or a huge duration stopped the
  whole file with HTTP 500. An entry of the source account that starts in the skipped hour now starts an hour later in
  every time zone.
- `csv-time-import`, `migration-kit`: a time in the hour that a clock change repeats is the first of the two in every time
  zone. Before, zones east of UTC took the second.
- `workspace-doctor`, `approval-payroll`: a date with a month 13 or a day 0 gets the message for a wrong date. Before, it
  gave HTTP 500.
- `migration-kit`: time that a member logged before an import keeps its rate, also on the day of the import, and each
  imported row of that day has the rate of the source. Before, Clockify gave every rate that the import set to all
  entries of the member in the project since midnight in UTC.
- `migration-kit`: a member has a rate of the source only while the import writes the member's rows in that project. A
  rate that an admin changes in Clockify during the import, or before a later start, stays. The page names a member
  whose rate changed during the import. Before, each start ended with the rates from before the first one.
- `migration-kit`: an import that stops gives the member the own rate back at once, and Close does it when Clockify did
  not answer at the stop. Before, the member kept the rate that the import had reached, also after the migration was
  closed.
- `migration-kit`: the import leaves out a row that starts after the source was read, and the page names it. Read the
  source again when it has started. Before, the entry lost the rate of the source to the next rate that the import set.
- `migration-kit`: a new start takes the earlier final check off the page.
- `migration-kit`: each start sends the rows and projects again that Clockify refused before.
- `migration-kit`: the preview names the rows that it leaves out and why.
- `migration-kit`: a row that repeats a row of an earlier import is not written when the file is imported again.
- `migration-kit`: the CSV form has a name of the list, so a second file can use the IDs of the first. The final check
  does not pass while rows are held back because an earlier import wrote another row under their ID.
- The examples `short-entries`, `long-entry-flag` and `approval-payroll` read the entry of every webhook with
  `deliveredEntry`, a deletion included. `time-ledger`, `budget-alerts` and `retainer-pace` keep their entries in a
  projection, which has the same rule. Before, a deletion that arrived again after a restore, and an update that
  overlapped a deletion, left a wrong row. The first "not found" for a new entry is no longer taken for a deletion. A
  read that Clockify refuses for another reason, such as a missing permission, fails the delivery and removes nothing.
- A job on D1 keeps its lease for as long as it runs, as on SQLite and PostgreSQL. Before, a job that took longer than 2
  minutes ended as `interrupted` on Workers, and its next call to Clockify failed. A run that has lost its lease still
  writes nothing: `job-lease.test.ts` lets two runs of one job overlap on SQLite and on D1.
- `timeEntriesIn` reads the entries of 8 users at the same time. Before, it read one user after another: with answers in
  150 ms, a page for 300 users got no answer within the 30 seconds that Clockify waits. Now it takes 9 seconds. The order
  of the entries is the same. An entry of a type that the kit does not know throws when `types` names some; before, it was
  left out of the total without a word.
- A job on D1 costs far fewer queries, because Cloudflare ends a run after 1,000. One query now reserves the slot of a
  request to Clockify and checks that the run still owns its job: 300 people's entries need fewer than 340 queries
  instead of 918. The check comes after the wait in line, so a run that loses its job while a request waits no longer
  sends it.
  `ctx.fencedAtomic` and `ctx.progress` cost one query each instead of two, and `ctx.sleep` checks the job every ten
  seconds and at the end instead of four times a second.
- A set-up that ends after an uninstall and a new installation with the same IDs leaves the new one alone. Before, it
  could remove or put off the new installation's own set-up, which then did not start again after a failure.
- `rows()` of a projection takes any number of values in `where`, such as the IDs of 300 people. Before, a filter with
  about 100 values failed on D1, which takes 100 parameters in one statement.
- The hourly job of a projection reads eight people at a time, and a run that ends early no longer starts over. With 300
  people and an answer of Clockify after 150 ms, the first copy takes 9 seconds and 431 D1 queries, not 45 seconds and
  2,121: Cloudflare ends a run after 1,000. Each group of eight stores how far the copy came, so the next run goes on
  there after a restart or a limit. When Clockify refuses one person's entries, their rows stay and the others are still
  read. The run then ends as failed, as before, also when it went on after a run that ended early. After eight reads in
  a row without an answer of Clockify, the run ends at once.
  [Cloudflare limits](docs/guides/production-kit.md#cloudflare-limits) has the numbers.
- Every installation gets its turn in the schedules, however many there are. The job that is due longest starts first,
  and the next one starts as soon as a place is free. The order comes from the database, so it survives a restart.
  Before, each check began with the lowest workspace ID and skipped the jobs that found no place: of 60 installations
  with an hourly job of a minute, 12 never got it in six hours. One check of 400 installations with nothing due costs 9
  queries, not 1,205. On Node, a check that the timer asks for during a long check comes right after that one.
- A job on D1 stops before Cloudflare ends the Worker. After 850 of the 1,000 queries of an invocation, the kit stops the
  open job as `interrupted` with the reason `query-limit` and starts no more. At the next check the first copy of a
  projection, a job with `ctx.processRow` or `ctx.deliver` and a set-up go on, and the jobs that did not start go first.
  The log says how many jobs wait, and names a job that starts over each time. Before, D1 refused the next query in the
  middle of the work, the run stayed open until its lease ended, and the installations behind it got nothing.
  `JobFenceReason` and `JobRefusal` have the new reason.
  [Cloudflare limits](docs/guides/production-kit.md#cloudflare-limits) says how many installations one run serves.
- A job with `ctx.processRow` for more than about 210 rows never ended in a Worker. Each row that had ended cost four D1
  queries again, so after some checks a run used all its queries for them. A run now reads the ended rows of its subject
  with one query, the latest 5,000.
- `ctx.deliver` needs three D1 queries for a message that it sends, not four, and none for one that was delivered, was
  refused or waits for a person. So an hourly job whose 300 messages are all delivered costs 13 queries, not 311. A job
  with more messages than one run of a Worker can send goes on at the next check: 1,000 people get one message each in
  four runs, nobody is left out and nobody gets it twice.
- A stopped job leaves no row unknown that it never sent. `processRow` marks a row sent before the write, and the write
  can still wait in line when the process stops or the run loses its job. Now that mark is taken back, and the next run
  sends the row. Before, an import showed such rows as unknown for ever. `JobFenceError.notSent` says that the write did
  not leave the add-on, and the Clockify SDK's `runWrite` answers it as `refused` with `not-sent`.
- The request budget that processes share through the database counts on the database's clock. So the clocks of the
  servers need not agree, and no request waits for ever because the clock of its process, or of a test, stands still.
- `long-entry-flag` takes an entry off its page before it changes the tags. Before, an entry that
  became short stayed on the page with its old length when Clockify refused to save it.
- `long-entry-flag` reads the entry again after it looked up or created its tag, directly before the save. The save sends
  every field of the entry. Before, an edit that a person made during the tag calls was lost, and an entry that they
  shortened became long again.
- `time-ledger` counts a stopped timer, a restored entry and the first part of a split entry at
  once. Before, they waited for the hourly job. `short-entries` corrects a split entry.
- `short-entries` shows the name of the person who logged an entry, not the user ID, and has a
  README that names its limits.
- `long-entry-flag` shows the name of the person who logged an entry, not the user ID.
- `long-entry-flag` flags nothing while its threshold is 0, and the page says so. Clockify sends 0 when an admin empties the
  field, and the add-on tagged every finished entry then.
- `required-fields-audit` and `required-fields-audit-pg` show the name of each person on the settings page, not the user
  ID.
- The pages of `short-entries` and `long-entry-flag` list at most 1000 entries and say when there
  are more. Before, the 1001st entry made the page answer 500.
- An entry of exactly a fractional limit, such as 8.3 minutes or 8.7 hours, is on the right side of
  it in the three examples.
- A webhook or a job of `time-ledger` that an uninstall overtakes leaves no row behind.
- The `workspace-doctor` example reads on after a short page in the middle of a list, and names every cause in the
  records that follow it. When a page comes back empty or twice, it still says what it did not check.
- The `workspace-doctor` example explains billable time that Clockify recorded at 0 with the rate that is set now: it
  gives the rate, what the time would come to, and the step that applies the rate to past entries. It asks for a new
  rate only when it knows that none is set. For time without a project, and for projects whose rates it did not read, it
  says that it does not know the current rate.
- The `workspace-doctor` example rounds an amount once for all entries. Before, it rounded each entry, so many short
  entries could come to a wrong amount.
- The `workspace-doctor` example asks an admin beyond the first 2,000 members of a workspace for a member's email. It
  says "Try again" only when a page of the member list was lost.
- The `weekly-report` example rounds an amount of exactly half a cent up, and its page says that rounded lines can add up
  to a little more or less than the total.
- The `retainer-pace` example reads the client of a project from Clockify for each webhook of an entry that still
  exists, and an older read or list does not replace a newer one. Overlapping or late deliveries no longer take
  hours out of a client's total or add them to a client that the project left. Migration 2 adds the time of the read to
  `project_clients`.
- The form of the `data-feeds` example lists projects, clients and people by name. Before, an admin had to type their
  IDs. The example needs the scopes `PROJECT_READ` and `CLIENT_READ` for these lists.
- The forms of the `retainer-pace` example take the name of a project or client. Its pages show an ID only where two
  retainers have the same name. The `workspace-doctor` example names an entry by its description and times, without its ID.
- The CSV time import names a row whose duration is too long for a date, such as a time stamp in the duration column.
  Before, the preview failed with a server error.
- The budget-alerts example counts an edit back to an earlier value and a second deletion of a restored entry. It reads
  the entry for every event, so a late deletion event does not remove an entry that was restored.
- The budget-alerts example raises no alert again after a change of the time zone or the reset, also from yearly to
  monthly and when a webhook overlaps the change. A threshold that is removed and comes back raises its next crossing.
  A new migration stores the schedule of the last evaluation. A reset hour is a time on the clock, also on the day of a
  clock change.
- The budget-alerts example changes the estimate, the reset and the time zone of a budget together with its use, when a
  recompute has read the report. Before, a webhook during a recompute, or after one that failed, could compare the use
  of the old period with the new estimate and post false alerts.
- The budget-alerts example lets an admin acknowledge every alert. Before, the form offered only those of the newest 100
  alerts, so an older one stayed open for good.
- The budget-alerts example raises the alerts of a budget period also after its end. Before, it looked only at the
  period that runs: an entry for last week that someone added on Monday, a timer that ran over the end of the week and
  money that was earned after the last hourly run of the week raised no alert. The hourly run now evaluates each ended
  period whose entries changed. Such an alert names its period on the page, and each message has the new `periodEnd`
  beside `periodStart`.
- The client-approval example reads the pending approval list once for each time-entry event, and not at all for an
  entry outside the period of each open review. Before, it read the list once for each open request of the person.
- The client-approval example ends the review of a client that has no time left in the timesheet, and prepares a new
  link when time comes back. When only approved time is left, it approves the request. Before, the request waited for
  that client, who had to approve an empty page. After a rejection it prepares no more links for that submission.
- The client-approval example reads the timesheet a second time before an entry event ends a review, marks an approval
  as changed or approves a request. Before, an overlapping event could make it approve time that no approver checks, or
  end a valid approval.
- The client-approval example shows a timer that stops, and an entry that is split, as a change after an approval. It
  takes the events `TIMER_STOPPED` and `TIME_ENTRY_SPLIT`.
- The client-approval example reads the timesheet again for an entry edit that repeats an earlier one, such as an
  edit back to an earlier value. Before, `once` delivery dropped it: a client got no link, or the tab kept an old
  approval.
- The hours per person on the page of the approval-payroll example add up to the week's hours. Before, three people with
  20 minutes each showed 0.33 h three times and a total of 1.00 h.
- The payroll page of the approval-payroll example opens when a week has more than 1,000 people or the history has more
  than 1,000 steps. It shows them in several tables or lists. Before, it answered 500.
- The approval-payroll example reads the time from Clockify for every webhook delivery (mode `reconcile`). Before, a
  change back to an earlier value sent the payload of an earlier webhook and was dropped as a duplicate, so the approval
  of the old hours stayed until the hourly check.
- The approval-payroll example reopens an approved week as soon as a running timer is stopped: it subscribes to
  `TIMER_STOPPED` too. Before, the page kept the approval of the old hours until the hourly check.
- The approval-payroll example does not subscribe to `TIME_ENTRY_RESTORED`. Clockify sends `NEW_TIME_ENTRY` for an
  entry that is back after an undo, and `TIME_ENTRY_UPDATED` and `NEW_TIME_ENTRY` for the two parts of a split.
- The approval-payroll example reads the changed entry again (`timeEntries.get`, no new scope) and also checks the week
  in which it starts now. Without that, a webhook that arrived while an earlier one for the same entry was handled
  left the week that the entry was moved into approved until the hourly check.
- A late webhook or hourly check of the approval-payroll example leaves a new approval alone when it read the time
  before the week was prepared again. Before, it reopened the week although the approved time was right.
- After an export, the approval-payroll example adds one `changed-after-export` step for each change of time. Before, a
  repeated webhook could add the same change again. A change back to the exported time is a step too.
- `ctx.sleep` fails with the reason when the add-on's clock stands still, as in a test with a fixed
  `now`. Before, it never returned.
- Under `checkInvariants` and `startTwin`, an error of a request that the emulator cannot answer
  (HTTP 501) names the operation and the emulator's reason. A person of a test who sends more
  requests than the emulator allows in one second of its clock waits on that clock instead of
  getting a 429 for ever, and a refused request of the add-on says why.
- A failure of `checkInvariants` while the harness waits names that wait and its phase, not the step
  before it.
- Webhook deliveries about one record of one installation run one after another, across events, webhooks
  and processes. Before, only deliveries of one event and path joined: a `TIME_ENTRY_DELETED` that came
  while the handler of `TIME_ENTRY_UPDATED` ran was handled at once, and the update then stored the
  deleted entry again. A delivery that finds its record busy is stored and answered 202, and the running
  delivery runs its handler next. When a stored delivery fails, the running one answers 503, so that
  Clockify sends it again. A `once` webhook takes its turn too.
- A webhook delivery that repeats a running one gets 503, in both modes. Before, it got 202: when the
  process of the running one died, Clockify had an accepted answer and sent neither again. A `once`
  delivery whose key is in progress gets 503 too. `reconcileLeases.reconcileOwner` says who holds a lease.
- Each stored delivery runs with a whole webhook lease. Before, all of them shared one lease, so the next
  delivery about the record could run beside them. A delivery that lost its turn runs no more of them.
- When a stored delivery fails, `onError` hears it and `failedWebhooks` lists it. A running delivery that
  gets 503 only because a stored one failed is not listed.
- `failedWebhooks` lists a delivery once, with the number of its attempts and the time of the first one
  that failed, until an attempt succeeds. Before, each attempt that failed was listed, and all of them
  stayed after Clockify's next attempt succeeded, so `replayWebhooks` ran them again.
- A webhook handler gets `ctx.receivedAt`, the time at which the delivery arrived, or its first attempt
  that failed.
- `BILLABLE_RATE_UPDATED` and `COST_RATE_UPDATED` take their record from the person and the project.
  Before, overlapping rate changes of two members of one project counted as one change, and one was lost.
  The change of a project's own rate, which names no person, takes its record from the project.
- `ctx.now()` says how old a reading of Clockify is: as old as its request, so take the time before the
  read. The `required-fields-audit` examples took it after the read of a new or changed entry, so an
  answer that arrived late counted as newer than a change that came in between.
- The first version of a webhook handler reads the record on a deletion too, when a person can restore it
  (`TIME_ENTRY_DELETED`, `EXPENSE_DELETED`). Clockify can send an old deletion again after the restore.
  The proposal lists a webhook that gets such a deletion and has no operation in `uses` that reads the
  record as a risk. It names no risk when a job of the add-on reads the records, because the webhook can start that job.
- A pass that follows an overlap runs with the last payload of each event to arrive. Before, it ran the handler
  again with the first payload. The `retainer-pace` example reads a project's client from Clockify and not
  from the payload.
- The examples approval-payroll, budget-alerts and client-approval handle a change that returns to an
  earlier state, and they and required-fields-audit, retainer-pace, short-entries and time-ledger
  receive the entry events that they missed.
- `create-clockify-addon`: the signed test of a Worker project with D1 waits until the job that an action
  starts has succeeded, as it does on Node. Before, it went on at once, and a scheduled run of the same job
  could then be refused.
- `create-clockify-addon --workflow generate`: `tests/invariants.test.ts` of a project on PostgreSQL uses a
  fresh PostgreSQL schema for each run. Before, it gave the add-on a SQLite database, which the SDK refuses for a `postgres` add-on.
- `timeEntriesIn` with `userId` or `userIds` type-checks for a handler whose `uses` has another
  `users` operation and not `users.list`, such as `users.getCurrentUser`. Before, the call failed
  with TS2345, because the client type asked for `users.list` whenever `users` was there. The helper
  now has two signatures: with the users named it needs only `timeEntries.listForUser`, and without
  them it needs `users.list` too. A call that names no user on a client without `users.list` is now
  a type error; before, it threw a `TypeError` when it ran.
- An action with a declared `body` type-checks, and the declaration types `ctx.body`, as a declared
  `query` types `ctx.query`. Before, `handlers.action({ body: {...}, handler })` typed `ctx.body` as
  `unknown`, so the project that the creator generates for a spec with an action `body` failed
  `tsc` with TS2322 in `src/generated/addon.ts`. `RouteInputs` takes the body declaration as its
  third type argument.
- The skill, the request-workflow recipe and the generated `AGENTS.md` of a spec project say how to
  finish: run `npm run format`, then `npm run verify`, and the work is done only when
  `npm run verify` passes. Before, no document named a command that fixes the format.
- A folder that a killed run leaves in a spec project no longer fails `npm run format:check`.
  `.workflow-invariants-*/` (the invariants run of `--workflow verify`) and `.planted-*/` (the
  copies that a planted-bug test makes) are in the generated `.prettierignore` and `.gitignore`.
  `--workflow verify` also removes its folder when SIGINT, SIGTERM or SIGHUP ends it.
- The Claude Stop hook of a spec project runs `npm run format`, then `npm run verify:fast`, then
  `npm run lint`. Before, it ran only `verify:fast`, so an agent could stop with code that failed
  `npm run verify` on format or lint. The hook took 4.7 to 5.8 seconds on the largest example
  of this repository.
- Spec projects have `npm run format` (`prettier --write .`). When `npm run format:check` fails, in
  `npm run verify` too, its last line says to run it. Before, a project had only the check, and
  code that passed its tests failed `npm run verify` on format alone.
- `create-clockify-addon --check` reports `E_GENERATED_DRIFT` when a spec project changes a script
  that `npm run verify` or the Claude Stop hook runs, or the Stop hook in `.claude/settings.json`.
  The message names each script. `--regenerate` restores them, keeps the other scripts and
  settings of the project, and adds each generated line that `.gitignore` or `.prettierignore`
  lacks. The `test` script stays the project's own. Before, a project could drop a check from
  `verify` and still pass.
- `create-clockify-addon --check` no longer reports `E_OPERATION_UNUSED` and `E_SCOPE_UNUSED` for a
  handler that reads through a kit or SDK helper, such as `timeEntriesIn` or `entriesStartingIn`.
  Each package now exports a `helper-operations.json` that lists the operations its helpers call
  (`uses`) or may call (`mayUse`), and the scope check counts them as used by the calling handler.
  The kit generates its file from `src/define` at build time (`npm run generate:helpers`), and
  `verify:generated` fails when the committed file differs.
- Every entry point loads again without the optional `@apet97/clockify115-sdk` peer. `/define`'s
  report and write helpers (`listAll`, `timeEntriesIn`, `writeOnce`) import the peer when called,
  and `dayWindow` computes local midnight itself from the paired model's date policy, so the root
  entry, `/testing` and `/define` no longer fail with `Cannot find module` in a consumer without
  the peer. The root entry's deprecated `testing` namespace holds the test keys and signed requests
  only; the invariant checker, which drives a `/define` add-on, stays on `/testing`.
- `--host` exercised nothing for a webhook-only add-on and still reported `ok`. It now makes the twin
  send every declared webhook event from a state change, as a user's change in Clockify would (a new
  entry for `NEW_TIME_ENTRY`, a created and deleted one for `TIME_ENTRY_DELETED`, and so on), and
  reports each in `report.webhooks`. `ok` is false when a delivery answers other than 2xx, the add-on
  reports an error, or no declared webhook was delivered. `--trigger <event>` picks events, and
  `host.trigger(event)` does the same from code.
- The request budget no longer forgets a workspace that has requests waiting or in flight (found by TLA-ts,
  `mission/runs/TLA-TS-01/REPORT.md` V3). In a process serving 1,000 or more workspaces, creating a lane swept every
  lane whose last dispatch was older than the window, including one whose queued request was waiting on a late timer;
  the next request of that workspace then started a fresh lane with an empty window, so the workspace could exceed
  `perSecond` and meet more 429s, and a 429 pause reached only one of the two lanes. A lane now counts its waiting and
  in-flight requests and is swept only when it has none.
- `processRow` checks ownership and marks a row sent in one statement, and a takeover no longer records `refused`
  while the previous worker's send can still land (found by TLA-ts, `mission/runs/TLA-TS-01/REPORT.md` V5). Before, the
  fence and the send were separate steps: a worker paused between them could send after its lease ended, after the new
  owner had read the row back as absent, and a later `releaseRow` would send a second time. Now the claim is one
  conditional update that requires the lease, the running subject and an active installation, and records the lease end
  as the row's `send_by` (job schema version 5 adds the column); `send(marker, { signal })` follows with no other step
  and its `signal` aborts at `send_by`. A worker that did not make the attempt reads it back only after `send_by` plus
  the attempt deadline (`addon.deadline`, 15 s); before then `processRow` returns the `possibly-committed` row.
  `releaseRow` clears `send_by`.
- A handler that outlives an uninstall and a reinstall can no longer write into the new installation (found by
  TLA-ts, `mission/runs/TLA-TS-01/REPORT.md` V2). `ctx.storage` is bound to the installation generation read when the
  request, webhook, link or job is bound, and each write (`put`, `delete`), feed key from `ctx.links`, job progress
  report and kept failed webhook is conditional on that generation: SQL writes add `generation = ?` to the installation check in the same
  statement (SQLite, PostgreSQL, D1), and the memory store compares the generation. A stale write throws
  `InstallationRemoved` (a request answers 401) and goes to `onError` with source `"storage"`; the new installation
  sees none of it.
- The page script shows the add-on's own words for a refusal or failure. A `{ status: "refused", message }`
  answer without a job `reason` showed "Not started. Reason: undefined." and now shows "Not started." with the
  message; a `{ status: "failed" }` answer shows as failed with its message instead of as done; and a 403 or 409
  JSON answer with a `message` shows the message instead of only "The request failed with HTTP 403". Found in the
  live developer-workspace installs and the Mac host checks of the reference apps.
- The reference apps' pages work in a real browser. The page script posts each form field as a one-item array and
  leaves read-only fields out, but `migration-kit` read only plain strings (Read CSV fell through to the Harvest
  reader and was refused, and Save mapping was refused), and `approval-payroll` read plain strings and carried the
  week and its version in read-only fields (Prepare answered 400, and Approve and Confirm sent neither). Their
  actions now unwrap one-value string fields, and `approval-payroll` posts the week and version as one checked
  option each.
- `workspace-doctor` reported "the rate changed" for new time on a project without a rate. Clockify sends such a
  project's rate as `{ amount: 0 }` and prices the time with the member's workspace rate; the doctor compared with
  0.00. A zero project or project-member rate is now no rate, and the current rate falls back to the member's
  workspace rate, then the workspace's, from `workspaces.get`.
- `create-clockify-addon --host` could hang after printing nothing: the host child sent its report but never
  exited, because Chrome's helper processes inherited Chrome's stderr pipe and kept it open after Chrome closed.
  Closing the browser now releases that pipe.
- `create-clockify-addon --host` (and `runLocalHost`) failed every run with a role other than owner or admin:
  an admin-only component or the settings page correctly answered 403, but the report required 200. Each page
  in the report now has `expected` (403 for those pages when the role is neither owner nor admin, else 200),
  and `ok` compares against it. The help, the typings and the local-host guide no longer call the host without
  `--offline` "offline": it refuses only the global `fetch` and Chrome traffic, while `--offline` on macOS
  denies raw sockets and `node:https` too.
- The local host (`--host`, `runLocalHost`, Add-on Studio) ran the twin with recorded decisions only, while
  `checkInvariants` uses `decisions: "model"`, so the host declined calls the invariants accept
  (`long-entry-flag`'s tag update, `approval-payroll`'s per-user entry list). `openHostSession` now defaults to
  `decisions: "model"` as well; pass `decisions: "recorded"` to allow only recorded answers.
- `create-clockify-addon --workflow propose` shows the invariants under `removed`, which hold after the add-on is
  removed, and names each one that changed since the approval. Before, the person who approved did not see them. An
  approved add-on that has such invariants needs a new approval.
- `--workflow verify` no longer trusts the project's own invariants test or verify script. An add-on
  that broke an approved invariant passed verify, audit and preview after
  `tests/invariants.test.ts` was edited to `assert.ok(report.ok || true)`. Verify now runs the
  approved `workflow/invariants.ts` itself, from a runner written fresh from the generator's
  template, after checking the file's hash against the approval; it also fails when `package.json`
  changes the generated scripts that `npm run verify` reaches. `workflow/verified.json` now covers
  `package.json` as well as `src/` and `tests/`, and a passing audit adds an `audit` entry to it.
- `--workflow verify` and `--workflow run` take `--no-offline`, so they work inside an outer sandbox
  where `sandbox-exec` cannot nest, and the local host's failure names that cause and the flag when
  `sandbox-exec` reports `sandbox_apply`.
- The readiness audit's `lifecycle.cleanup` check and `AddonInstance.residualData` (used by the
  local host's uninstall) no longer trust the spec or the `workspace_id` convention. They read every
  table from the database's catalogue and count the rows that hold the workspace's ID in any column,
  so a table keyed `ws`, or one the spec does not list, fails the audit. A catalogue that cannot be
  read fails the check instead of passing it, and the check is skipped, not passed, when the add-on
  stored no row of the workspace before removal. `residualData` now rejects when the catalogue
  cannot be read.
- `tokens.stored` searches every table for the plaintext installation token, after the example
  webhooks and jobs ran, not only `clockify_installations` after install. `auth.foreign` also sends
  each example delivery signed for the installation but naming another workspace.
- Uninstall no longer fails when a table references another without `ON DELETE CASCADE`: it deletes
  child tables first. The kit gains `sweep()`, which deletes the rows of installations that no
  longer exist; startup and `INSTALLED` call it.
- `checkInvariants`' built-in "uninstall removes the add-on's rows" check reads the database's
  catalogue through `residualData` instead of counting `workspace_id` rows in the tables the
  migrations declare, and no longer skips a table it cannot query.
- Job progress is keyed by installation and subject generation (kit migration 2). A stale run of an
  older generation can no longer overwrite the current run's progress, and the kit's progress
  store can no longer cross installations that pass the same subject ID.
- The `migration-kit` example read a wall-clock time without an offset (CSV `start`, Harvest `started_time` and
  the 09:00 day start) with the zone's offset at midnight, so a time after a daylight-saving change on the same day
  was an hour off (New York, 1 Nov 2026 20:00 became 00:00 UTC, not 01:00). It now uses the offset in force at
  that minute.
- Each reference app's README has an "Input coverage" table: every input its `src` reads, the values the tests give
  it and the planted change that ignores it. Inputs that no test varied are now varied, each with a planted test:
  data-feeds filters by one client or one user on alternate seeds, pulls without `format=` for a json or csv default,
  and suggests the viewer's zone; approval-payroll seeds non-billable entries, flips billable on a change, seeds a
  running timer and refuses non-public export addresses; migration-kit tests CSV cost rates, people without an email,
  Harvest clients and project codes, the suggested mapping (email before name, never an archived project), an
  inactive project member, and the final check's read-back of person, times, billable flag and rate; workspace-doctor
  plants non-billable time and billable time without a rate, a member rate on the project, both
  `timeRoundingInReports` values, a 10-minute rounding step and a second period; time-ledger plants an ignored
  minimum. approval-payroll's export invariant no longer compares a batch the payroll system refused (and did not
  keep) with lines prepared again afterwards.
- The reference apps' runs now vary the inputs their READMEs promise to honour, each with a planted test that must
  fail: data-feeds seeds entries either side of local midnight at both ends of the range in each zone (plant: report
  read in UTC); approval-payroll re-approves a changed week by the other manager (plant: the first approver in the
  batch); migration-kit imports in UTC, Europe/Belgrade or America/New_York (plants: zone ignored, Harvest day in
  UTC); workspace-doctor runs in EUR or USD with an entry that has seconds (plants: every amount in EUR, durations
  truncated); time-ledger saves whole seconds and seeds a running timer (plants: minutes rounded to nearest, a running
  entry recorded); long-entry-flag saves entries one second over a threshold (plant: length rounded to hours).
- The `long-entry-flag` example's page shows each flagged entry's user and start (UTC) with its length, longest
  first. Before, it showed only the lengths, ordered by user and start.
- The reference apps (`approval-payroll`, `data-feeds`, `migration-kit`, `workspace-doctor`, `long-entry-flag`,
  `time-ledger`) compare every field of what a customer sees with an oracle the app does not compute, and each
  README lists the fields, the check and the planted bug that proves it. Among them: the payroll batch's
  `approvedBy`, `confirmedBy` and week end, the feed's JSON envelope, units and reasons, the doctor's evidence
  texts and record counts, the migration's final-check totals, and each app's page and action answers. The
  `migration-kit` final-check delay reads `policy.lag.final` from the paired SDK instead of its own 30 s.
- In a component page, action or view of a `/define` instance, which calls with the viewer's token while a person
  waits, a Clockify read (GET or HEAD) answered 429 now waits for the workspace pause and is sent again, at most
  twice, instead of failing the handler. Webhooks still answer at once so that Clockify redelivers, jobs keep their
  own policy, and the request budget never resends a write.
  `llms.txt`, the background-job recipe, the API reference and the invariants skill now say so; they
  said page, action and view handlers send each request once.
- The short-entries example's webhook now runs in `reconcile` mode and reads the entry with
  `timeEntries.get` (new scope `TIME_ENTRY_READ`). In `once` mode a payload equal to an earlier one was
  dropped as a repeat, so an entry changed back to an earlier length kept the wrong length (seeds 63
  and 146 with repeated deliveries). The proposal was approved again.
- The data-feeds example's invariants accept a feed whose filters match no entry: the twin answers an
  empty summary report under model decisions, and the feed serves each money metric as one line
  without a currency or a number. CI checks 30 seeds of data-feeds, time-ledger, approval-payroll and
  workspace-doctor, up from 12.
- The data-feeds example's "same answer" invariant now compares every row line, for every metric and
  each grouping the twin answers (none, project, project then user), with the direct report's groups;
  before, it compared totals and one-level duration rows only. A planted test reads row money from
  the wrong report and must break it.
- The data-feeds example's currency invariant now compares every row, not only the totals, against
  the report split into two currencies, and its "same answer" invariant compares each row's names
  with the report's groups and every CSV column with the JSON field. A planted test serving one
  currency per row must break it.
- The approval-payroll example's export invariant now compares each line the payroll system received,
  field by field, with the stored approved line; before, it compared the batch digest only. A planted
  test that drops a line must break it. Its runs now also change an entry by a part hour, and the
  migration-kit runs import notes longer than 20 characters, so rounding or truncation shows.
- A project made by `create-clockify-addon` now ignores `workflow/verified.json` in `.gitignore`,
  as `examples/long-entry-flag` does; `--workflow verify` writes it on every passing run.
- `create-clockify-addon --host --offline` was refused as an unknown option combination; `--offline` is accepted
  again.
- `create-clockify-addon --check` reports `E_BARE_WRITE` in the `changed` handler of a projection too. Clockify sends its
  delivery again after an error, as for a webhook, so such an add-on made an expense twice without a word from the check.
  The same holds for a link with `feed` and `submit`: the system that calls it calls again when it gets no 2xx.
- `--check` reads a query that the code builds in steps (`let text = "SELECT …"; text += " WHERE workspace_id = ?"`) with
  the steps before its use. It read only the first one, so it refused a right query with `E_ROWS_UNSCOPED`. A query that
  gets its `workspace_id` only in an `if`, or loses it in a later step, is a finding.
- `--check` reads the short form of an object as it reads the long one: `{ sql, params }` for `E_ROWS_UNSCOPED` and
  `E_SQL_VALUE`, `{ start }` for `E_RAW_DAY_HOUR`, and `localPeriod(day, { timeZone })` for the decision about the time zone.
  Before, a query on the rows of every customer passed when its text stood in a variable with the name `sql`.
- `E_BODY_UNDECLARED` looks only at the body of the request. It also took `const { subject, body } = reminder()` for it.
- The questions and risks of a proposal count an add-on that keeps the time entries in a projection. `period.lateTime` is
  asked for a scheduled job that reads only the projection, `records.handEdits` for a write in `changed` or `reconciled`,
  and a page or view that every person can open is a risk when only admins may see the hours. Before, the proposal said
  nothing in these cases.
- The answer `skipped` to `period.runningTimers` also counts for the rows of a projection: `row.endedAt ?? ctx.now()` in a
  total fails `--check`. Code that tests the end and leaves before it counts, as in `if (!end) continue;`, no longer fails,
  and a `// running-timers: <reason>` comment accepts a clock that no total takes, as in a warning about a long timer.
- A `type` of the add-on's own data, such as the lines of a message, no longer stands for the check that leaves breaks and
  time off out of the rows of a detailed report. Only the `type` of a row does.
- `links.open` of `--ready` warns about a link with `feed` and `submit` when no test of the project sent it a call with
  success. Before, it passed an incoming call that always answered 500.
- `actions.access` of `--ready` no longer passes an action that it could not try. An action whose declared body refused
  every value is a warning. A handler that reads `ctx.request.body`, or gives `ctx` to a function of the project, is tried
  with the forms of the pages, as one that reads `ctx.body`. Such an add-on passed although a plain member could change the
  records of other people.
- `input.wrong` of `--ready` sends a wrong value for each query parameter alone, beside all of them together, also for the
  fields of a filter that the page shows, and for a view that reads a query which the spec does not declare. Before, a
  page passed that checks one parameter and breaks on the next.
- `E_REPORT_ROW_ID` of `--check` also finds a read of `id` beside an `_id`, as in `old._id === group.id` or
  `{ _id: group.id }`. Only `_id` of the same row in its place, as in `group._id ?? group.id`, is right. Before, a comparison
  of two reports passed as soon as one side was corrected, and it still found nothing.
- `E_PARTIAL_UPDATE` of `--check` also finds a member list that the code builds again from the user IDs, as in
  `project.memberships.map(({ userId }) => ({ userId }))`: it keeps each member and clears the hourly and cost rate of all.
  It also follows the bodies that `list.push(…)` adds to the list of a bulk update.
- The planted bugs also find a helper that the code imports in single quotes, read a test script with a second command or
  with an option such as `--test-reporter spec` or `--import ./tests/setup.ts`, and run the tests in a folder of `tests/` that the script names. When
  the only test of a place fails now and then, the report says so. Before, it counted such a bug as one that nobody can see.
- `npm run workflow -- propose` accepts a helper or a loop of `workflow/invariants.ts` that picks the call for each path, as
  in `method === "POST" ? world.action(path) : world.clock.sendFromComponent(path)`. A path that fits nothing in the spec
  is still a finding.
- A change in a source folder named `coverage`, such as `src/coverage`, ends the record of the last green `npm run verify`,
  so `--ready` checks the add-on again. The generated `.gitignore` ignores only the folder `coverage` at the top. In an
  existing project, `npm run regenerate` adds the line `/coverage/`; remove the line `coverage/` yourself when such a folder
  is in `src`, because Git leaves its files out.
- `--check` counts the calls in a helper that describes `ctx` or the client by shape, as in
  `(ctx: { clockify: { tags: { list(…): … } } })`, and in a class that keeps the client in a constructor parameter. Before, it
  passed an operation or a time window there that it refuses elsewhere. When the client goes into an object or a field
  whose type says only its shape, the check reports `E_CALL_UNFOLLOWED`.
- `--check` reads each comment above a call, so two comments such as `// raw-time-window:` and `// first-page:` can stand above
  one call in any order, and a reason can go on in the next line.
- `npm run regenerate` after a change of `store` also moves `tests/invariants.test.ts` to the new store, or names it when
  you changed it. Before, it kept the test of the old store, and `npm test` failed.
- For PostgreSQL, the proposal and `E_ROWS_UNSCOPED` of `--check` read the columns of `CREATE TABLE x AS SELECT …` from the
  query, as for SQLite. A copy with `SELECT *` has the `workspace_id` of its source, and a query on it without the
  workspace is a finding.
- `--shape` with `--request` tells the questions that the request itself raises, as `npm run workflow -- propose` does. `open` and
  `decisions` of `createFromShape` have them too. A request that starts with a heading such as `# Requests from payroll`
  stays whole.
- `--check` finds an address in the code (`E_OUTSIDE_ADDRESS`) and a service without an example answer (`E_OUTSIDE_ANSWERS`)
  also when they reach the call through a class, an options object, a pattern or a list. Before, such an add-on could send
  data to an address that its proposal does not name. `{ ...shared, method: "GET" }` is no `E_RAW_SEND` any more.
- `E_FIELD_EMPTY` of `--check` also finds a `readOnly` field that the body of the action needs: the page does not send such
  a field, so the action refused the form each time. It accepts a `dropdown` of at most seven options that starts with one
  of them, because one is always selected.

### Maintainer tools

- `npm test` uses every core and starts the slowest test files first on each machine, not only in CI. A file that failed
  in the last run still comes first. `VITEST_MAX_WORKERS` limits the cores.
- The root `Makefile` is gone. Each target was a second name for an npm script, and `addon-sdk-parity` did not run the
  parity tests. Use the npm script: `npm run ci:verify` in place of `make ci-verify`.
- `npm run harness:serve` writes its receipt to `.local/harness/receipt.json` next to the checkout, beside the token store.
  Before, it wrote into a `mission/runs/` folder that no clone has, so the observation ran to its end and the write then
  failed. Move a receipt that you have from `mission/runs/W1-S0-harness.json` to the new place.
- `scripts/ship.sh` names each scheduled check whose latest run is red, with its date and the command that shows it.
  Before, it looked only at the runs of the pushed commit, so a red weekly comparison with Clockify's live schemas stayed
  unsaid.
- `scripts/live-smoke.mjs` knows all 17 example add-ons, and runs one against the twin with `--twin`. CI runs all of them
  that way (`npm run live-smoke:test`). A stopped run deletes its records.
- `npm run release:preflight` refuses a release when npm has no version of `@apet97/clockify115-sdk` or
  `@apet97/clockify115-testkit` in the range that the creator writes into each project. Before, it said nothing, and
  `npm install` in each new project would have failed.
- `npm run local:new` ends with the refusal of `create-clockify-addon` and its exit code. Before, a stack trace of Node
  stood below it.
- `verify:scaffolds` starts each spec project and checks what it answers without a signature: a valid manifest, 404 for an
  unknown path, 401 for each page, and no service without `PUBLIC_BASE_URL`. Only the old templates had these checks.
  `npm run local:new` needs `--request`, `--shape`, `--spec` or `--workflow`.
- `npm run release:preflight` refuses a version on the line of the last release when this changelog has breaking
  changes, and a creator whose range does not accept the SDK. Before, it accepted 1.4.0 with all of them.
- `ci:sdk` runs `pair:test` and `harness:test`, which no CI job ran. A test fails when a `:test` script of the root is in
  no job. The harness test expects the signed API URL of the developer environment, which has no version.
- `npm run verify:full` and `verify:quick` run each step with `NO_COLOR`. They set `FORCE_COLOR` to `0`, which TypeScript
  takes as a wish for colour, so right tests that read its output failed.
- The lint reports a name in an `.mjs` file that no import and no global of Node gives.
- `npm run bench:agents:dry-run` fails when the deliberately wrong solution does not start or is not graded completely.
- Both CI workflows get the Clockify SDK with `npm run local:setup`, as a fresh clone does. The
  `sdk-pin` step, the checkout of `clockify-ts-sdk`, the inline SDK build and the `ln -sfn` lines
  are gone. Each job restores `.sdk/` from a cache keyed on the runner OS and the hash of
  `.clockify-ts-sdk-ref` and saves it right after the setup, so only the first run after a pin
  move builds the SDK. `pair:check` fails when a job differs from these steps.
- `npm run pair:check`, `pair:build` and `verify:full` work in both SDK modes and print the mode.
  In the fetched mode `pair:check` requires the checkout in `.sdk/<commit>/` to be clean, at the
  pin and equal to its build record, and `pair:build` does what `local:setup` does. A sibling
  `../clockify-ts-sdk` that is a link is accepted. `verify:scaffolds`, `verify:quick-start` and
  the benchmark read the SDK checkout that `node_modules` links to, not `../clockify-ts-sdk`.
- `npm run local:setup` needs no second checkout. Without `CLOCKIFY_TS_SDK_DIR` and without a
  sibling `../clockify-ts-sdk`, it fetches exactly the commit in `.clockify-ts-sdk-ref` from GitHub
  into `.sdk/<commit>/`, builds the SDK and testkit there and links them. A second run changes
  nothing, a build that stopped or no longer matches its record is done again, and the build of an
  earlier pin is removed. `local:setup` no longer runs `npm ci` or `npm run build` in this
  repository: a fresh clone runs `npm ci`, `npm run local:setup` and `npm run build`.
- The clockify-ts-sdk pin moved from `CLOCKIFY_TS_SDK_REF` in both workflows to one file, `.clockify-ts-sdk-ref`. `npm run pin:sdk` sets it from the clean paired checkout. Each workflow reads it in an `sdk-pin` step and checks out exactly that commit; `pair:build`, `pair:check` and `verify:quick-start` accept a pin that is the paired HEAD or one of its ancestors. A merge driver (`.gitattributes`, registered by `pin:sdk` and `pair:build`) resolves two moved pins to the newer one, or to the paired SDK HEAD when it contains both.
- `npm run docs:agents` also writes `llms.txt`: an index of the skills, recipes, guides, SDK
  entry points and example specs, and the rules an agent must follow (AM-4 write repeats, retries,
  pagination, money with currency, add-on scopes) with values read from the client's behaviour
  model. `npm run verify:docs` and the new `npm run docs:agents:check` fail when it is stale.
  `docs/quick-start.md` is the one-page path from a request to an installed add-on.
- Agent benchmark (`benchmark/`): 25 synthetic add-on requests with hidden acceptance tests that
  run the add-on against the testkit twin and check only its effects and answers. `npm run
bench:agents` runs an agent per task in a `platform` condition (SDKs, creator and skill) and a
  `raw` condition (OpenAPI, Marketplace docs and a bare Node template) in isolated scratch folders,
  grades them and writes a results table with both baselines, cost, time and defects by category.
  The default run is a 5-task sample with Sonnet 5.5; `--tasks all` runs every task. `npm run
bench:agents:dry-run` validates every task and grades the reference solutions without agents.
- Agent benchmark isolation and scoring: each run now gets its own sandbox profile that denies the
  whole bench work root, every checkout of both repositories, the results folder, shared temp
  folders and other agent sessions, and re-allows only the run's own scratch and temp folders and
  its condition's toolkit; grading moved out of the scratch folder, and the graded add-on runs under
  the same profile, offline. The dry run adds a sandboxed isolation probe. A grading timeout or a
  test count below the hidden file's declared count now fails a run, outages are decided only from
  the CLI's structured fields and stderr prefix (never the agent's answer), t28's re-run test
  compares entry state and `changed` rather than counting update requests, and new reference
  solutions cover t12 and t19 (raw) and t26–t30 (platform).
- The platform reference solutions of t09, t27 and t28 read the record directly before they save it, and decide again from
  that read. Before, they wrote a tag name that a person had just changed, flagged an entry that had moved to a working
  day, and swept an entry that had moved out of the month. `solution-edits.built.test.ts` changes the record during the
  add-on's other calls.
- `npm run generate:behavior` also copies the model's `errors.match` matchers. `npm run docs:agents`
  reads documented constants through the type checker, so a constant that reads the model renders
  its value.
- `npm run harness:serve` starts the private loopback service. The development
  manifest covers all 1.6 scopes, locations, four lifecycle hooks and 20 events.
  Signed requests use a local build selector and encrypted installation storage.
  GET and HEAD return consistent manifest revisions with or without a trailing slash.
  Blocked receipts require an empty vault at startup. An interrupted or oversized
  observation cannot establish a successful installation.
- Run `npm run harness:test` offline and `npm run harness:receipt` to validate
  the redacted live installation and refresh observation. The check correlates
  UI changes with manifest reads and installation events.
- `npm run pair:build` and `npm run pair:check` verify the SDK and testkit used
  locally against the commit pinned in both CI workflows. Diagnostics separate
  stale pins from misconfigured checkout steps and missing generated files.
  Pair verification reads both workflow files as YAML and checks each SDK checkout.
  It recognizes mixed-case checkout actions and dot and index forms of the
  workflow environment file reference. A source archive without Git metadata
  gets the same checkout instructions as a dirty tree.
- List repository checks with `npm run proofs`. CI checks that each listed command exists.

### Added

- A scheduled job can have `every: "minute"`. Then the Node runtime checks for due jobs each minute, and the generated
  `wrangler.toml` has a cron trigger of each minute. The shortest period was five minutes, so authors whose add-on had to
  act within a minute wrote a loop of their own, which no test runs and no uninstall stops. The generated end-to-end test
  now fails after 30 seconds, with what to do, for a scheduled job whose run does not end. It waited without a limit.
- `npm run deploy -- --config wrangler.test.toml` (`deployAddon({ config })`) deploys a Worker add-on a second time, as
  its own Worker with its own database, so that you can try the next version before customers get it. The file is a copy
  of `wrangler.toml` with other names. The command refuses a file that has the Worker name, a database or the address of
  `wrangler.toml`.
- `worker()` also returns `instance(env)`, the add-on that its `scheduled` uses. A deployed Worker had no way to call
  `replayWebhooks`, so the deliveries of an outage that was longer than Clockify's own repeats stayed in the database.
  `replayWebhooks(identity, { waitUntil })` gives the jobs that a handler starts to the invocation, as `runSchedules` does.
- `ctx.deliver` takes `notReceived: true` when a person looked at the receiver and the message is not there. With a higher
  `attempt`, a message with the status `unknown` then goes out once more under its ID, also when the spec says `leave`.
  Before, only a new ID could send it, which a receiver cannot recognize as a repeat. The add-on itself still never sends
  a message again after a 503 or another lost answer.
- `ctx.links.revoke(id, { subject })` also stops the page links of a subject, at once. A link that is made later works. A
  page link can last up to 92 days (`MAX_LINK_EXPIRY_SECONDS`), where 30 was the most. A client link for 60 days that an
  admin can withdraw had to be a feed link before, whose credential lands in the logs of a server.
- Another system can call an add-on. A link with `feed: true` and `submit` takes a POST with the credential of its URL: the
  webhook of a CRM, a shop or GitHub, or a Slack command. It answers 401 without the current credential, and
  `ctx.links.revoke` or a new URL stops the old one. Before, `submit` took only the form of the add-on's own page, and an
  add-on could learn of a change outside Clockify only by asking every few minutes. Recipe: `incoming-call.md`.
- `request-workflow.md` lists what no add-on can do, such as to lock a month or to say who changed a record, and what to
  offer instead. `propose` accepts a spec for such a request, because it checks only what the spec says.
- A generated project has `tests/answers.test.ts`. It asks every page, view and action in a workspace with entries at
  the edges of days and weeks, a second person, a running timer, breaks and time off, far from UTC, and compares each
  answer with the one that `npm run answers` recorded. It shows a later change of an answer. A person must read the
  recorded answers once, because the test cannot know whether they are right. In code: `edgeWorkspace` and `everyAnswer`
  from `/testing`.
- `everyEvent` of `/testing` plays the events of an add-on and its scheduled jobs in a workspace and returns what the
  add-on sent, also when the last write of each change failed the first time.
- The report of `checkInvariants` names each plan limit that no run reached, also in `unreachedPlanLimits`. An example is
  `billable: true` in `timeEntries.create`, which needs BASIC. `planLimits` in `/testing` lists the limits of operations.
- `onError` hears of a message of `ctx.deliver` that stopped after its last send to an address of the spec or of the
  operator. The add-on stops about 33 hours after the service began to refuse it, for example since its secret changed.
  The job still ended well, so nobody heard that nothing went out any more.
- `npm run deploy` asks the D1 database which migrations ran, and does not deploy a spec that has other statements for one
  of them. The add-on refuses to start on such a database, so every installation got 503 until the next deploy.
- `create-clockify-addon --regenerate` says when a structured setting seems to have a new ID. Each workspace keeps what it
  saved under the old ID, and the add-on used the default of the new one without a word.
- `ADDON_KEY_NEW` changes the key that encrypts the stored tokens and `ctx.secrets`. A start with both keys saves every
  value with the new one and says in the log when the old one can go. `createRotatingClockifyTokenCodec` does the same for
  a codec of your own. The guide said to wait until every row had been saved again, but nothing saved them, and a
  replaced `ADDON_KEY` cut off every installation.
- `create-clockify-addon` refuses a migration that adds a column which must have a value and gives the rows that exist
  none. SQLite and PostgreSQL refuse such a statement only when the table has rows, so `npm run verify` passed on its
  empty tables, and the release did not start where the add-on was installed. For `sqlite` and `d1` it runs each later
  version on tables with a row. PostgreSQL migrations are read as text.
- `onError` gets the name of the job that failed and its workspace, as `context.job` and `context.workspaceId`, and the
  log line of an add-on without `onError` names both. The line had only the text of the error, so nobody could tell from
  the log which customer and which job a failure belonged to.
- The generated test of a Worker with D1 runs the scheduled jobs every three hours for a week. It ran them once, at the
  time of the machine, so a job that works on Mondays ended well on a Tuesday without having done anything. The test
  prints what each job returned, and says when no run sent anything to an outside service. `clockedWorker` and
  `scheduledWeek` do this in a test of your own.
- `dayOff(day, person, { timeOff, holidays, groups })` says why a person does not work on a day: approved time off for the
  whole working day, a holiday or a free day of the week. Each add-on that sends reminders had to write this, and took a half
  day for a whole one or counted the same hours in two requests twice.
- The page about offline tests says how the tests of a Worker with D1 run on SQLite, in about half the time:
  `redefineAddon(addon, { runtime: "node", store: "sqlite" })`.
- `distinctNames(people)` gives each person of a list a name that no other one has. A page that had read the list of people
  had to read it again through `userNames`.
- The example `client-rates` keeps a value in step in a field that people edit too: the hourly rates of a client on all
  of its projects. It knows its own rates after a lost answer, a move and a new installation, and an admin decides about
  each rate that a person set. Rates that stood on a project before its first comparison are in a list of their own.
- The skill has a recipe for a value that people change too (`own-values.md`): what to store, whose value Clockify shows,
  and what an undo may take back.
- `startLocalHost` returns `outside`, the stand-in for the services that the add-on declares. Without a `codec` it makes a
  key, so `ctx.secrets` works, and `host.errors` holds the text of each error and of its causes in `message`.
- `twin.open(link)` and `world.open(link)` open a link of `ctx.links.url` in a test, as a person without an account does.
  `open(link, form)` sends the form of the page.
- `twin.addPerson({ name, manages, role, left })` adds a person to the workspace of a test and returns the ID. `manages`
  takes the IDs of the people and the projects of a manager.
- `examples/calendar-import`: each person brings their own private iCal calendar into Clockify. Rules with keywords choose
  the project and the tags, one button accepts a checked day or week, a moved event or series changes its one entry, and
  an edit in Clockify wins.
- `npm run ready` (`settings.limited`) and the generated end-to-end test save other values of the managed settings while
  Clockify refuses the first write of each kind for its rate limit, and name each write that never comes again. A loop of
  the add-on's own often looks right and never waits, for example because it reads `status` of an error that has
  `statusCode`. `limitedSettings` from `@apet97/clockify-addon-sdk/testing` does this in a test of your own.
- An installation can start a job: `"lifecycle": { "installed": { "start": "<job>" } }` in the spec, or
  `onInstalled: { start: "<job>" }` in `defineAddon`. It needs no handler file. One run is open at a time when Clockify
  sends `INSTALLED` again. The generated signed test and `checkInvariants` wait for the job. A set-up without a free
  place, or whose process or Worker ended, starts later: when another job ends, at the next check of the schedules, or at
  the next event of the installation. A set-up that failed starts again in the same way, first after about 5 minutes and
  then after pauses that double, at most once a day. After a missing scope or plan feature it starts again a day later.
  `serve` also checks for it when no job has a schedule. `runSchedules()` returns a set-up that it starts among its
  outcomes, so a caller that waits for each `completion` does not cut it off.
- `create-clockify-addon --check` reports a use of `ctx.clockify` in the handler of `installed` or `deleted`, with
  `E_HANDLER_INSTALL_CLOCKIFY` or `E_HANDLER_DELETE_CLOCKIFY` and the way out.
- Projections: a copy of the workspace's time entries that the SDK keeps correct. `defineProjection`
  from `@apet97/clockify-addon-sdk/define` declares the copy, and `defineAddon({ projections })` adds its
  table, five webhooks and an hourly reconcile job. `rows(ctx, filter)` reads it. `changed` runs after a
  delivery and `reconciled` after a reconcile. `checkInvariants` checks that the copy equals Clockify's
  entries, and `timeEntrySteps` and `timeEntryFaults` from `@apet97/clockify-addon-sdk/testing` are the
  steps and faults for that check. An entry leaves the copy only when Clockify does not find it by its ID, so
  a late deletion of a restored entry and a list that changes while it is read remove nothing. A delivery or a
  job that an uninstall overtakes leaves no row behind. A projection cannot have a name that SQL reserves, such as `order`.
  [`docs/maintainers/projections.md`](docs/maintainers/projections.md) explains the rules.
- `create-clockify-addon`: the `projections` block of `addon.spec.json`. The creator computes the scopes,
  writes `src/generated/projections.ts`, the handler files of `changed` and `reconciled`, and
  `tests/projections.test.ts`. An action with `start: "projection.<name>"` starts the hourly job now. The
  recipe is `projection.md` in the skill.
- `@apet97/clockify-addon-sdk/testing` exports `watchUpdates(clock)`, which compares each update of an add-on with what
  it does to the record in the emulator, and `updateBody(operation, updates)`, the code that builds the body of an update
  from the record. `openTwin` returns the result of the first as `twin.updates`.
- `redefineAddon(addon, changes)` in `/define` gives the same add-on with other parts: the migrations of an earlier
  release, another store, or jobs that a tool watches. `checkInvariants` uses it for `upgrade`, which refused an add-on
  with a projection.
- `create-clockify-addon <directory> --shape <shape>` (and `createFromShape`) creates a working add-on of one
  kind: `team-report`, `threshold-alert`, `bulk-fix`, `import` or `scheduled-export`. The project has its spec,
  handlers, page, invariants and planted bugs, and passes `npm run verify` as it is. The command prints the questions
  that the shape leaves open. The skill lists when to take each shape and when not.
- `--workflow start` lists the shapes, with when to take each one and when not. The reader chooses one, or none.
- `questions` in the spec holds the questions of one add-on that are not among the decisions, each with its
  options and the state of its answer. An entry there and in `decisions` can say `"by": "open"`: nobody has decided, and
  `choice` is what the code does now.
- An open decision or question is work that is not done. While there is one, `--workflow approve`, `--ready` and
  `--deploy` refuse, also with `--force`. `--ready` and `--deploy` list each one with the values that it takes, and say
  which ones the agent may decide itself. `--check` and `npm run verify` accept them and print one line that counts
  them. `E_DELIVERY_UNDECIDED` counts an open `delivery.lostAnswer` as undecided.
- `parseCsv` and `parseTime` in `/define` read a file that a person imports. `parseCsv` gives the records of a CSV text, or
  the row whose quote does not close. `parseTime` reads a date and time in a time zone. It refuses one that does not
  exist, such as 30 February, and says when a clock change skipped it.
- `defaults` of `checkInvariants` gives a default step or fault a weight, or leaves it out with a reason. The
  report and `workflow/PROPOSAL.md` show the reason. A step in which the emulator refuses a request of the
  add-on is left out too, and the report names the operation.
- `world.clock.state` has types for the lists that rules read most: `InvariantEntry`, `InvariantUser` and
  `InvariantExpense`. A suite with its own types for them compiles as before.
- The report of `checkInvariants` says how often each step ran (`steps`), how often a request or a delivery met
  each fault (`faults`) and what did not run (`leftOut`). The generated `tests/invariants.test.ts` prints it.
- `checkInvariants` has four new built-in rules: every page answers, a record whose requests fail stops no
  other record of a scheduled job, an update after a 429 keeps what a person changed meanwhile, and a change of
  the add-on does not lead to the next one without end.
- A rule in `settled` with `delivered: true` is also checked before a scheduled job can repair what a late,
  repeated or reordered delivery broke.
- `forEachRecord` (`/define`) does the work of a job for each record. An error of one record does not stop the
  others, and the run ends as failed. It stops when Clockify does not answer for five records in a row, and it
  takes an async generator, which reads each record when its turn comes.
- The recipe `import-in-step.md` says how an add-on undoes only its own import. Its job gives `planImport` an empty source
  for all days that have a stored piece: it deletes what is still as the add-on wrote it, and leaves what a person
  changed, moved, deleted or made. An entry counts as deleted only when Clockify does not find it by its ID.
- The recipe `emulator.md` describes the fault option `operation`, and names the kinds that do not take it.
- `create-clockify-addon --check` (and so `npm run verify`) prints `pending E_APPROVAL_STALE` when
  the approval in `workflow/approval.json` is out of date: it does not cover the request, the spec or the invariants
  as they are. The line does not fail the check, because only a person can approve. `--ready` and `--deploy` refuse the project until the person has.
- A scheduled job can have a period in minutes: `every` takes `5 minutes`, `10 minutes`,
  `15 minutes`, `20 minutes` and `30 minutes` as well as `hour` and `day`. The recipe
  `scheduled-job.md` says what a period promises.
- `--workflow propose` refuses, before a person approves, what a later step would refuse and that needs
  no generated code. `E_WORKFLOW_FINDINGS` lists every finding with its advice, and no proposal is written:
  an operation that needs a higher plan than `minimalSubscriptionPlan`, memory storage, the placeholder
  key, a migration that fails on an empty database, a type error in `workflow/invariants.ts`, an unknown
  or refused option of the harness, the emulator, a step or a fault, and a step that calls an action, view,
  page, webhook or setting that the spec does not have, or that calls a route with the wrong method.
- `--workflow approve` and `--workflow run` make the checks of `propose` again. A change to the invariants or
  to a migration that the text of the proposal does not show can therefore not reach an approval unchecked.
- `workflow/invariants.ts` can import the files that `generate` writes to `src/generated`, such as
  `decisions.ts` and `codec.ts`, before `generate` runs. `propose` checks it against the current spec.
- The proposal shows each route with its method, path and access level, also an action with `start` and
  the job that it starts, and a link, which anyone with the link can open. It shows the settings inside groups, and for each setting the description and who can
  change it. "Risks to review" names each operation that deletes or overwrites a record in Clockify, with who
  can start it, and the fields of each operation that need a higher plan, such as
  `billable: true` of `timeEntries.createForUser` on FREE, and each table without a `workspace_id` column.
  The tables are the ones that the migrations leave, after each DROP and RENAME. The
  text of every proposal changes, so an approval that covered the earlier text needs a new one.
- `outside` in the spec names each service outside Clockify that the add-on talks to: whose address it is (`url`, `variable`
  or `typedBy`), what the add-on `sends` or `reads`, and its operator `variables`. The proposal shows each service and lists
  the data that leaves Clockify as a risk.
- A handler uses a declared service in one of two ways. `ctx.outside.<id>.fetch()` calls it and gives its answer.
  `ctx.deliver("<id>", message)` of a job brings a message there. The kit gives both the same checks: https only, a typed
  address only on a public host, no redirect, a size limit, and a deadline that includes the lookup of the host name. A
  query in the declared address stays in each call. A service without `sends` takes no body and no message.
- `ctx.deliver` stores the exact body before the first send and posts the same text again under the same ID, signs it,
  follows `Retry-After` without waiting in the job, holds the other messages to an address that hangs and sends them
  before the one that failed, sends a message again after a wrong address or wrong credentials, and at once when the
  address changes, limits the sends, and reads a send that a restart cut off as a lost answer. A message that is too
  large is refused and stops no other one. With `send-again`, a person can start a message over after the limit.
  `readBack` asks the service after a lost answer. The state is in the table `clockify_addon_deliveries` (kit
  migration 4).
- `readAnswer` of a message says what the body of a 2xx answer means, for a service that answers 200 for a failure too,
  such as the Slack Web API: accepted, refused, or `later`, after a fault of the service or with a wrong token. When
  nobody can read the answer, the message is `unknown` and is not sent again by itself. Without the function, each 2xx
  answer counts as delivered.
- `answers` of a service in `outside` holds an example of each answer that the add-on reads there, by a part of the path.
  `outsideReceiver()`, `twin.outside`, `checkInvariants`, the local host and `--ready` give it to the add-on. Without one
  they answer `{"ok":true}`, which a handler that reads the service takes for a failure.
- The decision `delivery.lostAnswer` (`send-again` or `leave`) says what happens to a message whose answer was lost. The
  proposal asks it when the spec has a job, and either a service in `outside` gets data or the request names another
  service. The generated `addon.ts` carries the answer.
- `variables` in the spec declares an operator variable that belongs to no outside service. A handler reads it on
  `ctx.variables`.
- `ctx.secrets` in every handler and job keeps the secrets that a person types in the add-on or that the add-on makes,
  such as a signing secret or a bot token, encrypted with the key that protects the installation token. A value of the
  operator is a variable instead. `create-clockify-addon --ready` has the check `secrets.stored`: it types a value into
  each `secret` form field and fails when a table holds it in plain text.
- `create-clockify-addon --check` reports a call that goes around `ctx.outside` and `ctx.deliver`, or a message to a
  service that the spec does not declare (`E_OUTSIDE_UNDECLARED`), an address in the code (`E_OUTSIDE_ADDRESS`), a body or
  a message for a service without `sends` (`E_OUTSIDE_SENDS`), a call of a service with `reads` but without an example in
  `answers` (`E_OUTSIDE_ANSWERS`), a declared service without a use (`E_OUTSIDE_UNUSED`), a message to the Slack Web API
  without `readAnswer` (`E_ANSWER_UNREAD`) and a variable read from the environment (`E_VARIABLE_UNDECLARED`). It also
  reports `ctx.deliver` without the decision (`E_DELIVERY_UNDECIDED`), or when neither a job with `every` nor
  `reconciled` of a projection sends or starts the job that does (`E_DELIVERY_UNSCHEDULED`), a result of `ctx.deliver`
  that the code drops (`E_RESULT_UNREAD`), and a message ID with the time or a random part, which is another one in each
  call (`E_MESSAGE_ID`). `npm run ready` warns with the npm packages that the handlers use. Migration: an add-on that
  calls another host declares it in `outside`, and an environment variable in `variables`.
- `create-clockify-addon --check` reports a send with `ctx.outside` in a job, a webhook or a lifecycle hook, where nobody
  waits for the answer (`E_RAW_SEND`). `ctx.deliver` is the way there. A `// raw-send: <reason>` comment above the call
  accepts one whose answer the handler needs. The check, `npm run ready` and the verify step of the workflow list each
  accepted comment.
- Regeneration refuses to replace an `.env.example` that the author wrote.
- An add-on refuses to start with a missing or malformed operator variable. The message names the variable and never its
  value. `.env.example`, `npm run deploy`, the preview's deploy commands and `npm run ready` name the variables.
- `OUTSIDE_LOCAL_ORIGIN` is the one variable that sends every call to an outside service to a loopback origin.
  `outsideReceiver()` in `/testing` provides one. It records each call and can refuse or redirect it, answer 429 with
  `Retry-After`, break the body after the status, close the connection or never answer. The generated tests, `checkInvariants`
  (`world.outside`), the local host and the readiness check use it. An error in `answer`, such as an assertion that fails,
  is kept in `errors`: `close` throws the first one, and `checkInvariants` fails with it.
- The outside services of a test fail by themselves. In a run of a job, `checkInvariants` can refuse a message of
  `ctx.deliver`, answer 5xx or 429, or take the message and lose the answer, as the seed chooses. Every service works
  again before the settled rules. When a job has several messages for a service, `checkInvariants` also refuses the first
  one and fails if the job does not send the others. `defaults` weighs each of these faults or leaves it out.
  `create-clockify-addon --ready` shows the result as `jobs.messages`. It also warns about a job that gives no message an
  `attempt`, because no person can send such a message again after its ten sends (`messages.again`).
- The recipes `outside-service.md`, `send-message.md` and `typed-address.md` have one complete add-on. It declares two
  services, sends them messages from a job and lets a person type an address. Its job reads each message and its address
  again directly before the send, because a person can change them while the job sends, and an error at one message does
  not stop the others. The examples `approval-payroll`, `budget-alerts` and `weekly-report` send with `ctx.deliver`, and
  the last two keep their signing secret in `ctx.secrets`. An installation that exists keeps its settings, its secret and
  its messages: a new migration changes the tables, and the first run moves the secret out of them.
- `writeOnce` takes `read`, which runs directly before each send and gives the record to the write. When it returns
  `undefined`, nothing is sent and the status is `not-needed`. `beforeResend` accepts a job's `ctx.fence`. A handler passes
  no deadline: the kit knows how long somebody waits.
- A start or a stop of a timer and the delete of an invoice line are sent once. They do not name the record that they
  change, and in the pause after a rate limit the person can start another timer. Before, `ClockifyAddonClient.request`
  and `writeOnce` sent them again, so the new timer ended. Their error now says that nothing was applied and which record
  to read first. `writeOnce` sends them again only with `read`; without it, it returns `rate-limited` or `not-sent` after
  one send. An entry with an `end` is sent again as before.
- `stopTimer` in `/define` stops the timer that the handler decided on. Clockify's stop names a person and no entry, so
  the helper reads the running timer before each send and says when Clockify stopped another one.
- `workedDays` and `workShifts` in `/define`: the time worked on each local day, split at midnight, and the shifts of a
  person with the rest before each. Overlapping entries count once, and a clock change counts the hours that passed.
- `hoursToMilliseconds` in `/define` converts a limit in hours, such as 8.2, to whole milliseconds.
- `viewerCalendar` in `/define` gives the viewer's time zone and week start. It throws when Clockify does not give the
  profile, so that an action never writes for the wrong days. A page that shows something rather than nothing passes
  `{ assumeUtc: true }`: UTC and Monday then stand in, and `assumed` says so.
- The proposal asks whether breaks, holidays and time off count (`period.entryTypes`), and `--check` compares the answer
  with the code. The proposal and the handler stub say that the stop of a timer names no entry. The stub ends a
  forgotten timer at its limit, and no longer at `ctx.now()`.
- The recipe `local-time.md` covers entry types, limits in hours, work over midnight and rest between shifts, with code
  that the repository type-checks. The recipe `stop-timer.md` ends a timer that somebody forgot at its limit.
- The recipe `scheduled-job.md` has Cloudflare's limits for one run of a Worker, such as 1,000 D1 queries, and says how a
  job stays below them in a large workspace. `webhook-handler.md` says that no event tells of a changed holiday, `people.md`
  where the working days of a person are, and `request-workflow.md` how an invariant waits for a job. `offline-test.md`
  lists the records of the emulated workspace, with a time-off request that already counts.
- `deliveredEntry(ctx.clockify, ctx)` from `/define` gives a webhook handler the time entry of a delivery
  as Clockify has it now, or `undefined` when it is gone. `currentRecord(ctx, read)` does the same for
  any record. Both read again when Clockify does not show a new record yet. When a `NEW_` event still
  finds nothing, they throw, so that Clockify sends the delivery again. When a later attempt, 15 seconds
  after the first or more, finds nothing either, they give `undefined`: somebody deleted the new record.
  The webhook stub of a new add-on starts with the one that fits its events and `uses`. `recordOrGone(read)`
  is the read for a job: once, and `undefined` when Clockify no longer has the record.
- The proposal names a webhook that follows time entries without a scheduled job that reads them again,
  because a bulk edit can send no event.
- `isClockifyNotFound(error)` from `/clockify115` says whether a call failed because Clockify has no such
  record. It also knows the malformed ID that the SDK refuses to send.
- The example payload of a time-entry webhook has `task` and `tags`, as Clockify's deliveries have, and
  no `taskId` and `tagIds`.
- `isWorkspaceAdmin(user)` from `/define` tells whether a person of `users.list` is the owner or an admin. The list calls
  the owner `WORKSPACE_OWN`, not `OWNER`. It throws for a person that was read without `"include-roles": true`.
- `projectManagers(ctx.clockify)` and `teamManagers(ctx.clockify)` from `/define` find who
  manages a project or a person. Each reads the list of people once, for any number of projects or
  people. The owner and the admins stand in when nobody does, and `standIn` says so. `projectManagers`
  throws when Clockify's list does not say which projects a project manager has. The recipe `people.md`
  shows both, and a test compiles each call that a generated handler stub shows for the kit's helpers.
- `entryFingerprint` from `/define` gives a short text that changes with every field of an entry that a person can edit,
  custom fields included. An action that deletes an entry compares it with what the person saw. The stub of a handler with
  `timeEntries.delete` shows it.
- `planImport` from `/define` decides what to create, update, remove and leave alone when Clockify
  follows a source outside it, such as a calendar. An event that moves is one update of its entry, also when its whole
  series moves, which changes every original start: `seriesOf` says which events belong together. When a person changed
  or deleted the entry, the plan leaves it and names the new place of the event, so that no run books the event twice. An
  event that moved from a past day is `held`. The recipe `import-in-step.md` has a complete job.
- The recipe `link-page.md` says when to use a page link and when a feed link, and shows an action that
  renews a page link.
- The error for a dropdown of people without a start value says that Clockify starts it with the person
  who installs the add-on, and names the hosted settings page as the way to start with nobody.
- `userNames` adds the email address to a name that two people share, and gives the email address for a
  person without a name. Before, both people had the same label and a person without a name had "".
- The generated end-to-end test and `tests/twin.ts` run the emulator with `decisions: "model"`, as
  `checkInvariants` does, so that it also answers operations such as `users.findUserTeamManagers`.
- `clockHourIn(day, hour, timeZone)` in `/define` gives the instant when a clock in a time zone shows an hour of a day,
  also on the day of a clock change: 09:00 in New York on 1 November 2026 is 14:00 UTC.
- `checkInvariants` fails when a handler asks `jobs.progress` only for IDs that no job has, and names the
  IDs under which the jobs reported (`INVARIANT_JOB_PROGRESS`). At the end of a run in which a job
  reported progress, it opens each page of the manifest once, without faults.
- `observe` receives `job-progress` events: a report of a run, and each `jobs.progress` read with the
  route or job that asked and whether a job has the ID (`found`). A `switch` over the event type without a default needs the new case.
- `createBridgeGuard` and `createClockifyBridgeClient` take `writes`, a counter of the writes that
  Clockify can have applied.
- The proposal of the request workflow asks the questions that a request leaves open: time zone, week
  start, running timers, rounding, who may see the result, whose records it has, deactivated users,
  amount, currency, archived projects and deleted entries. `settings.zero` asks what 0 does in a number
  field of the settings form, because Clockify stores a field that an admin empties as 0. `hosting.platform` asks
  where the add-on runs when the request names Cloudflare, Node.js, PostgreSQL or SQLite and the spec has another
  runtime or store. What the add-on reads raises the questions about running timers and breaks, and no word of the
  request does. The list of entries that `stopTimer` needs raises the one about the time zone only when the request
  speaks of a period. Each question has an example and what each option does to it. The answers go into `decisions` in
  `addon.spec.json`, as `answered` or as `defaulted` with a reason. `--workflow approve` refuses with `E_WORKFLOW_UNDECIDED` while a question
  has no answer. The project gets the choices in `src/generated/decisions.ts`, and the spec check
  reports `E_DECISION_CONTRADICTED` when a handler uses another time zone than the recorded one. The
  viewer's time zone is accepted for `user`, and so are the plain dates of a `localPeriod` in any zone. A
  `// wide-window: <reason>` comment accepts a window that only has to hold every entry, such as one in UTC with a day
  more on each side, when the code then gives each entry its day in the right zone.
- `create-clockify-addon [directory] --impact <operation>[,<operation>]` (and `findAddonImpact`) lists each add-on,
  handler and file line that uses a Clockify operation, directly or through a helper of the SDK or the kit, and
  what runs the handler. `--impact @drift-report.json` takes the drifted operations of a `clockify-ts-sdk` drift
  report. The directory is one project or a folder of projects. A drifted operation that the installed client does
  not know is listed as not checked. An operation in `uses` without a found call is listed too.
- The scope check (`--check`, `--ready`) finds a Clockify call in more forms: a string key
  (`timeEntries["get"]`), nested and rest destructuring, a function from an object or from `import()`, and a helper
  passed as a value. It does not count a function that a file only imports.
- `create-clockify-addon --workflow propose` lists in `workflow/PROPOSAL.md` what changed since the approval:
  scopes, operations, webhooks, handlers, job states, migrations, invariants, decisions and the rest of the spec.
  The digest covers the list. For an approved add-on without a change it prints one line. The approval record keeps
  a copy of what it approved, with a hash that finds an edit of the record. Without an intact copy the proposal says
  that the changes are unknown. A record from before this version has none.
- `--workflow propose` prints the open questions, each with its options and the edit of the spec, before
  `workflow/invariants.ts` has a rule or a step. Before, it asked for a rule first, so an author needed an empty rule
  to see them.
- `--workflow propose` refuses `workflow/invariants.ts` when it imports code of the project other than `src/generated`
  (`E_INVARIANTS_IMPORT`). The approval covers no such file, so a change there changed the approved rules unseen.
- `--workflow propose` runs `setup()` of the invariants in each seeded world, up to the point where it needs the add-on
  (`E_INVARIANTS_SETUP`). Before, an error in it showed only after the approval.
- `--workflow verify` no longer says that its runs had faults. Before, it always reported runs "with faults", also when no
  fault occurred. The report of `checkInvariants` lists each fault that ran.
- A project with a page or a job gets `tests/twin.ts` too, and `tests/routes.test.ts` has a test for each page. Before, a
  project with only a page had no helper to test it.
- An item of `body` in `defineComponent` can be `false`, `null` or `undefined` and shows nothing, as in `html`. So
  `people.length > 1 && html` with a template is an item. Before, the type refused it.
- `npm run local:new` refuses to start a project when `addon-sdk/dist` is not the build of the source beside it, and says
  to run `npm run build`. Before, the project used the old build, and no error named it.
- The proposal advises a new version for a changed migration only for an add-on that is deployed. A draft can change its
  version 1.
- `--workflow propose` and the prompt of `--workflow approve` print the questions that were not asked
  because the request has no word for them. `proposeAddon` returns them as `notAsked`.
- The proposal lists as a risk each recorded answer that no rule and no step of the invariants tries, with the record
  that is missing, such as an entry that still runs. `proposeAddon` returns them as `untested`, `--workflow propose`
  prints them, and the readiness check `decisions.tested` warns while no test of the project has the record either.
- The proposal asks four more questions that the spec raises, without a word of the request: what a new setting does to a
  period that is over and to a message that waits (`settings.change`), what happens to a value that somebody set by hand
  and that a webhook or a scheduled job writes (`records.handEdits`), from which day a new rate counts
  (`money.rateSince`), and whether a figure for a time-off balance is the new balance or is added (`records.balance`).
- With a word of the request it also asks what happens to the rest of a limit when its period ends (`limits.carryOver`),
  which budget counts, with or without expenses and for a project or its tasks (`limits.budget`), whether time counts that is
  not billable (`period.billable`) or that somebody logs after its period has ended (`period.lateTime`), when a record is a
  duplicate (`records.duplicates`), and what taking back does with a record that somebody changed (`records.undo`).
- `request.measure` asks which figure a word stands for, such as "far below", "forgotten" or "normal working day", when no
  number field of the settings form gives the figure.
- `period.weekStart` takes `setting`, the weekday that an admin sets in the add-on. `money.currency` takes `per-record`:
  each amount has the currency of its project or client, and nothing is added up.
- `decisions.tested` and the proposal also name `period.billable` without an entry that is not billable, `limits.budget`
  without a budget that has an option set, and `money.rateSince` when no test names the `since` of a rate.
- The answers of `money.rateSince` say what Clockify does with a new rate: without `since` it changes the whole day of the
  change, counted in UTC, and time that somebody adds later has the new rate for every day.
- A rule of `decisionPoints` can have the conditions `scheduled`, `unattended`, `sends`, `saves` and `unmeasured`, and a point
  the fields `commonWords` and `unlisted`.
- The proposal lists a risk when `people.viewers` and the access level of a page or a link in the same
  spec contradict each other.
- `create-clockify-addon --planted` (`npm run planted`, `checkPlantedBugs()`) finds tests that cannot
  fail. A test that only checks "answers 200 and returns a list" passed with hours that are always 0.
  The check plants one bug at a time in a copy of the project and runs the project's tests on it: a
  bug in a kit helper that the add-on calls (a period one day or one week early, the end of a list
  lost, deletes lost, a running timer counted, another user's entries, the approval period before the
  right one), at most 20 in the add-on's own comparisons and time arithmetic, and the ones that `tests/planted.json` lists. An entry of that
  file that does not fit the code or does not compile is refused with `E_PLANTED`, and the message names
  each such entry. With `"all": true`, an entry plants its bug at every place where its text is, such as
  the access level of each page in `src/generated/addon.ts`.
  It prints `warning E_PLANTED_BUG` for each bug that no test notices, with the place and what to
  check. `E_PLANTED_UNSTABLE` names a bug whose effect changing test data hides, `E_PLANTED_NONE` a
  run in which no test noticed any bug, and `E_PLANTED_TEST` a test that could not be used.
  `--ready` and `--workflow verify` name such a test too, also when they pass.
  `npm run verify` ends with `npm run planted -- --within 60`, which stops after 60 s and prints how
  many bugs it tried. After 30 s it goes on with the test files that have passed and names the others.
  When it tried no bug, its last line says so (`E_PLANTED_TIME`).
  `npm run planted -- --part 1/2` tries half of the bugs, so that two CI jobs can share a long run.
  `--ready` and `--workflow verify` try every bug and fail with the check `planted`.
  `checkAddonReadiness({ planted: false })` leaves it out. The verify script of a project changes: run
  `npm run regenerate` once.
- Worker spec projects have `npm run deploy` (`create-clockify-addon --deploy`). It runs
  `npm run verify` and refuses to deploy when it fails, unless `--force`. Then it creates the D1
  database on the first deploy and writes its ID to `wrangler.toml`, applies a `migrations/` folder,
  sets `ADDON_KEY` as a Worker secret when the Worker has none, deploys the same bundle as the
  workflow preview with `wrangler deploy` to the Worker named in `wrangler.toml`, and checks that the
  deployed `/manifest` answers 200 and validates. It prints the URL to install by URL in Clockify and
  never prints a secret. `deployAddon()` is the same in code. The
  [deployment guide](docs/guides/deployment-and-operations.md#deploy-a-workers-project) has the
  steps and a Node recipe. Regenerating a Worker project adds the script.

- The local host and the readiness audit use the paired SDK's plan matrix. A host session and `state()` carry
  `features`, the Feature flags of the chosen plan; `switch({ plan })` starts a workspace whose settings and
  answers follow that plan (a feature the plan lacks answers as Clockify does, and setting it is refused).
  `--ready --plan PLAN` (`checkAddonReadiness({ plan })`) checks the add-on's operations against another plan
  than `minimalSubscriptionPlan`, and each gap names the missing features.
- `create-clockify-addon . --tunnel <hostname>` serves a spec project's add-on from this machine at a
  named Cloudflare Tunnel's stable hostname, in developer mode, so an add-on installed by link in a
  Clockify developer workspace receives its real lifecycle calls and webhooks. It prints one line
  per signed call, without tokens. It refuses an add-on for Cloudflare Workers at once and names `--deploy`:
  Node cannot run one. In code, `startAddonTunnel({ serveAddon })` takes an add-on that you start in your own
  process. See the [local host guide](docs/guides/local-host.md).

- Add-on authors no longer work around the kit for request input, settings defaults or reports
  (additive; nothing changes for existing add-ons):
  - A `TXT` or `LINK` setting can default to empty: leave out `value` (spec, `text()`, `link()`) or
    give `""`. Clockify's schema needs one character, so the manifest carries a single space
    (`EMPTY_TEXT_SETTING_VALUE`) and `ctx.settings` reads exactly that space as `""`.
  - View and action paths can have `:name` segments, such as `/api/sweeps/:jobId`; the decoded
    segments arrive in `ctx.params` (typed from the path) and in `AddonRequest.params`. The base
    router matches them after exact paths, on Node, Express and Workers alike. Components, settings,
    webhooks and assets keep exact paths, and two routes of the same shape are refused.
  - Views and actions declare `query` (and actions `body`) field types: `string`, `date`, `number`,
    `integer`, `boolean`, `string[]`, with `?` for optional. The SDK checks and converts them before
    the handler runs and answers 400 with `{ errors }`; `ctx.query`/`ctx.body` are typed. Without a
    declaration, `ctx.query` holds the first value of each parameter.
  - `ctx.timeZone` (the viewer's zone from the token, or UTC) and `ctx.days(from, to?, zone?)`, the
    instants of calendar days in a zone (`dayWindow` outside a handler). A bad day, reversed range
    or unknown zone answers 400.
  - `HttpError(status, message)`: throw it from a view, action or link submit to answer
    `{ error: message }` with that status.
  - Report helpers in `/define`: `timeEntriesIn` (every finished entry starting in a window, for
    one user or the whole workspace, each once), `listAll` (every page or throw), `projectNames`,
    `workspaceCurrency`, `entryHours`, `entryMilliseconds`, `round` and `csv` (RFC 4180 response).
  - `ClockifyAddonClaims.timezone` is typed.
  - `create-clockify-addon`: the spec schema takes `query`/`body`, path parameters and TXT/LINK
    settings without `value`; generated contexts type `ctx.params`, `ctx.query` and `ctx.body`; the
    signed offline test sends sample values for declared inputs; a page gets no button for an
    action with a path parameter.

- The `build-clockify-addon` skill has a `local-time.md` recipe for totals by day, week or month in
  the user's own time zone and week start. Its view takes the zone and week start from
  `users.getCurrentUser`, builds the period with `localPeriod` and reads the entries with
  `entriesStartingIn` from `@apet97/clockify115-sdk/dates`, and the recipe names the mistakes the
  twin now shows: a period's own instants sent as list bounds, days built in the server's zone and a
  week assumed to start on Monday. `SKILL.md`, the request workflow and `llms.txt` point to it, and
  `addon-sdk/tests/local-time.test.ts` runs such a view in the twin in New York with a Sunday week
  start.
- `examples/long-entry-flag`: the request "flag a time entry longer than 10 hours with the tag
  long-entry and list this week's flagged entries for admins" taken through every request-workflow
  step (start, propose, approve, generate, verify, audit, preview). Its webhook reads the entry, adds or
  removes the tag with `timeEntries.update` and keeps the admin list; it is in `verify:examples`.
- Durable at-most-once sends across runs: a job subject's rows stay until uninstall, so runs that
  share a subject ID share them. `ctx.releaseRow(rowKey)` on the job context reopens a `created` or
  `refused` row for one more send under a new marker, and returns false without a change for a row
  that may have been sent. `JobStore.listRows(subjectId, { after, limit })` and `ctx.jobs.rows(subjectId,
{ after, limit })`, available in every handler, list a subject's rows in key order. `ctx.sleep(ms)`
  on a `/define` job waits on the add-on's clock and checks the fence; pass it to the peer's
  `createClockifyLag`. Implementers must add these members (see Breaking).
- The migration-kit example sends through `processRow` on one job subject per source account, reads
  back with the peer's `resolveUncertainWrite` on `ctx.sleep`, and runs its final check on that
  subject; its own receipt ledger, resend and polling loops and Node timers are gone. A new invariant
  compares every imported entry with the generated source data. The data-feeds example reads its
  metrics from the peer's `SEMANTIC_CATALOG` (`duration` and `billableDuration` replace
  `tracked_seconds` and `billable_seconds`; feed layout 2).
- `@apet97/clockify-addon-sdk/jobs` adds `sqlPlanJournal(db, { workspaceId, addonId })`, a plan
  journal in the add-on database for `ws.apply(plan, { journal })` from
  `@apet97/clockify115-sdk/plan`. Every worker of an installation shares it on SQLite, PostgreSQL or
  D1, each reservation is one conditional statement, and its rows are removed with the
  installation. Run `migratePlanJournal(db)` (namespace `CLOCKIFY_PLAN_JOURNAL_NAMESPACE`) after the
  SDK migrations.

- `create-clockify-addon --workflow <step>` takes a plain-language request to a verified add-on:
  `start --request`, `propose`, `approve --by`, `generate`, `verify`, `audit`, `preview
[--dry-run]`, and `run`, which runs the steps in order and reports where it stopped. `propose`
  writes `workflow/PROPOSAL.md` with the spec, the plan of API effects from the behaviour model
  (effect, scope and retry safety with evidence labels), the invariants and the risks. `approve`
  binds the reviewer to a digest of the request, spec, invariants and proposal; any later change
  makes `generate`, `verify`, `audit` and `preview` refuse with the new code
  `E_WORKFLOW_UNAPPROVED`. `generate` adds `tests/invariants.test.ts`, which checks
  `workflow/invariants.ts` with `checkInvariants`. `preview` builds a self-contained Node bundle
  with a Dockerfile, or a Worker bundle with its `wrangler.toml`, plus `preview.json` with the
  exact deploy commands; it never deploys, and `--dry-run` starts a Node bundle offline and
  compares its manifest. The same steps are exported as `startAddonRequest`, `proposeAddon`,
  `approveAddon`, `generateApprovedAddon`, `verifyAddon`, `auditAddon`, `buildPreview` and
  `runWorkflow`. New refusal code `E_WORKFLOW`. Skill reference `request-workflow.md`, guide
  `docs/guides/request-to-addon.md` and the worked example `examples/short-entries`.
- The generator leaves a top-level `workflow/` folder alone, so a new spec project may already
  hold the workflow's files.
- `@apet97/clockify-addon-sdk/jobs`: `JobContext.fencedAtomic(statements)` applies SQL statements in
  one transaction together with the job's ownership check. Before, a handler could only call
  `ctx.fence()` and then `ctx.db.atomic(...)`, so a lease lost or an installation deactivated
  between the check and the commit still committed the write. Now no statement commits without
  ownership at commit time and the call throws `JobFenceError`; PostgreSQL holds the checked rows
  until commit. Migration: replace `await ctx.fence(); await ctx.db.atomic(writes)` with
  `await ctx.fencedAtomic(writes)` (and single `ctx.db.run` writes with a one-statement list).
- `jobFenceErrorOf(error)` returns the `JobFenceError` in an error's cause chain. The Clockify
  client wraps the fence error of its transport, so `error instanceof JobFenceError` missed it.
- `examples/workspace-doctor`: a read-only reference add-on that explains wrong amounts, missing entries, rounding
  and time-zone surprises with the records it read. It checks its operations against the behaviour model, keeps its
  answers in `ctx.storage`, and declares its invariants as property tests against the twin with faults, with three
  planted bugs that each break one.
- Feed links in `/define`: a link with `feed: true` (spec: `"feed": true` under `links`) is a
  revocable pull endpoint for Excel, Power BI and similar tools. `ctx.links.url` returns a URL with
  the credential in the `key` query parameter (`FEED_KEY_PARAMETER`), also accepted as
  `Authorization: Bearer`; a GET returns the handler's response as it is, with `no-store`. A feed URL
  has no expiry: a new `url` for the same subject replaces it, the new `ctx.links.revoke(id, { subject })`
  stops it, and uninstall or reinstall ends it. A feed takes no `submit`. Page links are unchanged.
- `examples/data-feeds`: admin-defined JSON and CSV data feeds on the report money layer, served
  with the defining admin's access, with declared invariants and planted bugs that break them.
- `examples/approval-payroll`: weekly approval by a manager, confirmation by a different payroll
  officer, change detection after approval, and an export sent once per week through the job row
  ledger with read-back. It declares its invariants as seeded property tests against the twin and
  shows three planted bugs that each break one.
- Reference application `examples/migration-kit`: one import engine with a Harvest adapter and a CSV
  adapter. It keeps source/account/workspace receipts with payload hashes in `ctx.storage`, writes a
  receipt before each create so a lost answer or a crash is read back instead of sent again, locks
  the mapping at the first start, refuses a stale preview (`PLAN_STALE`), lists row refusals and
  stops after five in a row (`ROW_REJECTED`), sets project member rates per rate period, restores
  the rates in effect before the import, and reconciles every written row. Its invariants run
  against the twin under fault injection, and two planted bugs each break one of them.
- Production kit in `/define`: `ctx.storage`, JSON storage confined to the verified installation
  (`get`, `put` with `expectedRevision`, `delete`, `list` with prefix and cursor) in memory, SQLite,
  PostgreSQL and D1, in handlers, webhooks, lifecycle hooks, links and jobs.
- `installMigrations`: per-installation data migrations that run once each, in order, at install and
  at startup for existing installations, and `AddonInstance.migrateInstallations()`.
- Job progress: `ctx.progress({ done, total, message })` in a job and `ctx.jobs.progress(subjectId)`.
- Failed webhook deliveries (a throw or a 5xx answer) are kept with their verified claims and
  payload until an attempt succeeds. `AddonInstance.failedWebhooks(identity)` lists them and
  `replayWebhooks(identity)` runs them again through the same deduplication.
- Structured observability: `RuntimeEnv.observe` receives request, Clockify call, rate-limit,
  lifecycle, webhook, migration and uninstall events without tokens, query strings or bodies;
  `jsonLogger()` writes them as JSON lines and `AddonInstance.metrics()` returns counters.
- Local Clockify host in `create-clockify-addon`: `startLocalHost` runs an add-on in a simulated
  workspace backed by the testkit emulator with role, plan, currency and time-zone switches, blocks
  non-loopback network access, drives pages, actions, webhooks and jobs, takes screenshots in
  headless Chrome and checks that uninstall leaves no data. `runLocalHost` and
  `create-clockify-addon --host [--offline]` do the same for a spec project and print a JSON report;
  `--offline` denies outbound network at the OS level on macOS. Add-on Studio now runs on the same
  engine (`openHostSession`) and gains currency and time-zone switches.
- `AddonInstance.residualData(identity)` counts the rows that still name an installation. It is
  empty after a clean uninstall.
- The `clockify-sdk-kit` migration namespace adds `clockify_addon_data`, `clockify_addon_versions`,
  `clockify_addon_webhook_failures` and `clockify_addon_job_progress`, each cascading from
  `clockify_installations`.

- `@apet97/clockify-addon-sdk/clockify115`: `createClockifyBridgeClient` builds a workspace client
  from a verified credential. `serviceOrigins` validates signed service URLs against the parent
  origin. `compileManifestScopeGuard` compiles the manifest and handler policy. `createBridgeGuard`
  binds it to one workspace and throws before dispatch when the policy refuses a request.
- `@apet97/clockify-addon-sdk/stores/sql` has SQL statements, the database contract and versioned
  migrations. `/stores/sqlite`, `/stores/postgres` and `/stores/d1` adapt a Node SQLite database, a
  PostgreSQL pool or a Cloudflare D1 binding and create the Clockify stores on it.
- `@apet97/clockify-addon-sdk/jobs` has job state machines, leases, row receipts and recovery. Run
  `migrateJobs(db)` before you use a low-level job store.
- `@apet97/clockify-addon-sdk/define`: `defineAddon` defines an add-on with typed handlers. Each
  handler can call only the operations in its `uses` list. `compile()` gives the manifest and its
  scopes without a server or a database.
- `@apet97/clockify-addon-sdk/runtime/node` and `/runtime/worker`: `serve` starts a definition on
  Node, and `close()` drains the server and its jobs. `worker` gives the `fetch` and `scheduled`
  handlers of a Worker, which uses the `DB` D1 binding by default.
- `@apet97/clockify-addon-sdk/ui/component`: `defineComponent` serves a component document.
  `mountClockifyComponent` mounts it in the browser and calls its actions and views.
- `create-clockify-addon --spec <file>` generates a project from a v2 add-on spec, which keeps the
  routes, settings, storage and allowed operations of each handler together. Each declaration gets
  a handler file in `src/handlers/`. A Node project stores data in `memory`, `sqlite` or
  `postgres`, and a Worker project in `memory` or `d1`.
- `@apet97/clockify-addon-sdk/ui/blocks`: `html`, `unsafeHtml()`, `table()`, `list()`, `form()`,
  `parseForm()`, `FormError`, `MAX_TEXT_LENGTH`, `pageScript()` and `pageStyle`. A component body
  accepts `Html`, and a handler can return `Html` as an HTML response. A `FormError` from
  `parseBody` or from an action, view or link submit handler becomes `400 { errors }`. A `text` field with
  `multiline: true` shows a text area in `form()`. `form()` refuses a field ID that is another
  field's ID followed by `-hint`, `-error`, `-state`, `-clear` or `-<number>`, so no two elements
  share an ID.
- `secret()` is a form field for a saved secret, such as a signing key. `form()` shows "set" or
  "not set" and an empty password input, and never the saved value. `parseForm()` returns
  `{ kind: "keep" }` for an empty field, `{ kind: "replace", secret }` for a new secret and
  `{ kind: "clear" }` when its separate clear box is selected. After a save, `pageScript()` empties
  the field and shows the new state.
- Generated pages serve `pageScript()` and `pageStyle` as `/assets/actions.js` and
  `/assets/page.css`. Run `--regenerate` to update `src/generated/pages.ts`.
- Spec projects get the `build-clockify-addon` skill for Claude Code in `.claude/skills` and for
  Codex in `.agents/skills`. Its task recipes are in `create-clockify-addon/skill/references`. Run
  `--regenerate` to add it, then delete `.claude/skills/verify-addon`, which the creator no longer
  writes.
- Each field of `addon.spec.schema.json` has a description for editor completion.
- Each member of the handler contexts has a JSDoc description that says what it is and what it can
  throw. The skill recipes list the members with these descriptions.
- The webhook recipe treats a delivery as a notification. When the order of the changes matters, a
  handler reads the entity again, because a reconcile pass runs with the first payload.
- The offline-test recipe explains the emulator clock. The seed data follows `now`, so a test that
  examines dates sets `now` and the add-on clock to the same instant.
- The creator spec has `links`. Each link page gets `src/handlers/links.<id>.ts`, and with
  `submit: true` also `src/handlers/links.<id>.submit.ts`.
- A job can take `every: "hour"` or `every: "day"` (`jobs.<id>.every` in the spec). The Node
  runtime starts due jobs for each active installation at startup and every 5 minutes, or only when
  the application calls `addon.runSchedules()`. A Worker starts them from its `scheduled` handler.
  Processes that share a store start a job once per period.
- Link pages are served through signed credentials that expire. A credential is bound to the
  workspace, the add-on, the installation, the link route and its subject, and stops working when
  the installation is removed or installed again.
- Every response from an HTTPS origin sends `strict-transport-security: max-age=31536000`.
- `create-clockify-addon --ready [--json]` (`npm run ready`) and `checkAddonReadiness()` check
  Marketplace readiness with the add-on running in the emulator. When the add-on cannot run, the
  report says why, with paths and tokens masked. `checkAddonReadiness()` stops when its `signal`
  aborts.
- `create-clockify-addon --studio [--port <port>]` (`npm run studio`) and `startAddonStudio()`
  serve the add-on, its page previews and the emulator on one loopback origin. The Studio switches
  roles, plans and themes, sends webhooks, starts jobs, and shows state, readiness results and
  masked logs. It restarts the add-on after each change, and refuses cross-site requests and
  emulator calls without an add-on token.
- Readiness has a `key` check. It fails when the manifest key is the placeholder
  `replace-with-your-unique-addon-key` and tells you to set `key` in `addon.spec.json`.
- In a job, `ctx.clockify` waits out a rate-limited read: an operation whose effect is `read`,
  including a POST report such as `reports.detailed`. It waits as long as Clockify asks, at most
  `policy.addon.hintCap` (30 seconds), checks the job's fence and sends the read again, at most
  `policy.addon.waits` (5) times for each call. It never repeats a write. Page, action and view
  handlers (a viewer token) send a `GET` or `HEAD` answered with 429 again after the workspace pause,
  at most twice; webhook and link handlers send each request once.
  `createClockifyBridgeClient` takes `repeatFence` for the job behavior.
- A defined add-on without `onError` writes each failure to stderr as one redacted line. An
  `onError` replaces this default.
- `create-clockify-addon --check` and `checkAddonScopes()` compare the Clockify calls that each
  handler reaches in `src`, through helpers, aliases, destructuring and casts, with its `uses` and
  the manifest scopes. They report `E_CALL_UNDECLARED`, `E_OPERATION_UNUSED`, `E_CALL_DYNAMIC`,
  `E_SCOPE_MISSING` and `E_SCOPE_UNUSED` with the file and line. A link page and its submit handler
  share one `uses` list and are checked together. `--check` reports a finding of an untouched
  generated stub as `pending` and still passes; any other finding makes it exit 1. When the project
  cannot resolve the SDK types, `--check` skips the scope check and `checkAddonScopes()` refuses
  with `E_SCOPE_CHECK_UNAVAILABLE`.
- Readiness has new checks: `scopes` (the static scope check, which fails when it cannot run),
  `tokens.stored` (the installation token is not stored in plain text), `lifecycle.cleanup` (after
  `DELETED`, no table that the spec's migrations create holds a row of the workspace) and
  `performance` (each page, lifecycle and webhook request answers within a local budget of 2000 ms;
  the Marketplace guidance gives no number). Each check carries `guidance`, the Marketplace page it
  enforces, also exported as `readinessGuidance`; `--ready` prints it under each failed check.
- `@apet97/clockify-addon-sdk/testing`: `defineInvariants` and `checkInvariants` run seeded property
  tests of an add-on's business invariants against the Clockify twin of
  `@apet97/clockify115-testkit`. Each run installs the add-on in a fresh workspace and database,
  takes random steps with twin faults (`clockify-429`, `repeat-page` and the others) and the
  delivery faults `webhook-lost` and `webhook-repeat`, checks the invariants after each step and
  after `settle`, and removes the add-on. With `upgrade: { from }`, the first run installs the
  release with migrations up to `from`, stores its data, upgrades and goes on. Built-in invariants
  check that an upgrade keeps the installation and that removal deletes it and every row of the
  add-on's tables. A failure names the invariant and the seed that replays it, with the trace.
  `formatInvariantReport`, `assertInvariants`, `seededRandom` and `migrationTables` help.
- `checkInvariants` can act as other people, restart the process and stand between the add-on and
  Clockify: `world.action(path, body, { user, role })` sends a page action as another person of the
  emulator's workspace, with the role that this workspace gives them,
  `world.restart({ crash, laterMs })` starts a new instance on the same database (with `crash`, the
  old one is abandoned mid-work), `world.advance(ms)` lets virtual time pass for the add-on, the
  schedule and the twin, and `world.events` holds what the add-on reported through `observe`. New
  options: `setup(world)` runs after `INSTALLED`, `transport(request, next, world)` sees and may
  rewrite or hold each Clockify request, `emulator` may be a function of the run's seed, and
  `removed` rules are checked after removal. The four M4 reference apps declare their invariants
  with it.
- `examples/approval-nudges` is a Cloudflare Worker with a D1 database that the request workflow made. It reminds people in
  Slack of a timesheet that is not submitted, and managers of those to approve, in each person's own morning and never on a
  day off. A tab on the time-off page says who gets no reminder, and why. Its tests run the built Worker with 300 people
  and count the D1 queries of a run. Its README says how to deploy it.
- `examples/time-ledger` uses every spec feature: a component with a job action, managed settings,
  two migrations, an hourly and a resumable job, webhooks and all four lifecycle handlers. Its tests
  declare its invariants, pass them, and show that each of three planted bugs breaks one.

### Fixed

- `create-clockify-addon --host --offline` no longer refuses `--offline` as an unknown option.
- `checkInvariants` moves the twin's clock one virtual second before each step and before
  `settle`. Before, the clock never moved, so a run that made more than 50 add-on requests in all
  was rate limited for the rest of the run and its jobs retried until they timed out. A failure
  trace now also names each operation the twin had no recording for, such as
  `twin has no recording for timeEntries.update (PUT /workspaces/…/time-entries/…)`, where it
  showed only `Clockify request failed (HTTP 501)`.
- `--workflow preview` lists a blocker when `--workflow verify` has not passed for the approved
  files and the current `src/` and `tests/`. A passing verify records `workflow/verified.json`.
  Before, a preview of code that failed its invariants listed no blocker.
- `--workflow propose` lists a page's own views and actions as routes, not as pages with an
  `undefined` type, and says `Stored tables: none.` without the uninstall sentence when there are
  none. `--workflow start` gives the starter spec the key `clockify-addon` when the directory name
  is shorter than the 2 characters a key needs.
- The generated `tests/addon.e2e.test.ts` reads a route's reply as JSON only when it is JSON, so a
  view that sends a CSV or another file passes.
- A `/define` job checks its ownership before every Clockify request it sends, not only before
  writes and repeats. Before, a report that `runTimeReport` repeated with `HIDE_AMOUNT` after a 403
  was a new read and went out after the lease was lost or the installation deactivated. Now it is
  refused and the run ends `interrupted`.
- A bridge client whose write or repeat fence refused a request refuses every later dispatch with
  the same error. Before, an outer retry (`maxRetries` on the typed or raw client) restarted the
  request past the refused repeat fence and sent it again.
- A job run that a fence refused ends `interrupted` with the fence's reason even when the client
  wrapped the error or the handler caught it. Before, a wrapped fence error ended the run `failed`
  or, when caught, `succeeded`. `classifyClockifyFailure` rethrows a fence error instead of
  calling it `unavailable`, and the row ledger keeps a fenced send pending instead of storing it as
  `possibly-committed` `unreadable`.

- `--regenerate` does not add back a generated dependency or script that you removed.
- The first generation from a spec with `icon` copies the icon from beside the spec.
- The spec quick start in the creator README installs both peers with `npx -p`.
- A signed link reads the clock at each check. Fake timers now expire a link without the `now` option.
- The documented quick starts pass `--key`, so the projects that they make do not serve the
  placeholder key.
- The page script leaves read-only fields out of the form body. `parseForm` keeps their declared values, so a
  copyable link no longer goes into a request body.
- Generated webhook examples carry IDs of 24 hex digits. A handler that reads the entity a delivery names,
  such as `timeEntries.get` with the entry ID, now passes its generated end-to-end test and the readiness
  probe. Run `--regenerate` to update `src/generated/fixtures.ts`.
- A job start that another process's lease refused tries once more one second after that lease
  expires, if that process never ended its run. After a crash and a restart within the lease, a
  scheduled resume no longer waits for the next period. A live process renews its lease and keeps
  the job. Without lease renewal timers, as on D1, there is no second attempt.
- On PostgreSQL, an uninstall no longer deadlocks with a running job. It locks the installation's
  job leases before its subjects, the order that a job takes, and tries up to three times after a
  deadlock (`40P01`) or a serialization failure (`40001`).
- Definition errors name what to change. An invalid manifest names the field, such as
  `/key must NOT have fewer than 2 characters`, and a webhook error names its declaration, such as
  `webhooks[0] lists NEW_TAG twice. Remove one of them.`
- Stored credentials that the token codec cannot read, for example after a key change, are reported
  to `onError` with source `storage` and an `AddonStorageError`. The message names the workspace
  and points to `createRotatingClockifyTokenCodec`.
- `jobs.status()` returns a subject with status `repairing` while another runner takes over its
  run, instead of throwing `JobRepairPendingError`.
- The PostgreSQL webhook FIFO cap locks per lease table, so add-ons in different schemas of one
  database no longer wait for each other.
- A health check that throws is reported to `onError` with source `health`. `/healthz` still
  answers 503.
- Error redaction keeps a message that contains the word `headers` or `body`, such as
  `invalid headers`, for `onError` and the stderr line. Before, it replaced the whole message with
  `[redacted]`. Tokens, JWTs, long IDs, query strings, claims and the other credential patterns are
  still redacted.
- The line of a failure keeps the code that a service answers at the end of a text, such as `token_revoked`, and names
  the route of a failed Clockify request also when the request had a query. Before, both were `[redacted]`.
- `startTwin`, `checkInvariants` and `--ready` show an error of the add-on with its own text, without tokens. The author
  of a test needs it, and a log hides a text such as "Give each row a unique key."
- A parent origin that is not exact, such as one with a trailing slash, fails with a message that
  names `parentOrigin` and `CLOCKIFY_PARENT_ORIGIN` and asks "Did you mean" with the parsed origin.
- A signed request for services outside the parent origin is reported to `onError` with source
  `router`. The message names the signed API address, the parent origin and developer mode.
- A component, settings page, link page, lifecycle or webhook handler that returns an object with
  only `status`, `headers` and `body`, one of them not valid, fails with a `TypeError` that names
  the field and answers HTTP 500. Before, `{ status: 503, headers: { "retry-after": 30 } }` from a
  webhook was sent as JSON with HTTP 200, so the delivery counted as handled.
- These handlers return `HandlerResponse` from `@apet97/clockify-addon-sdk/define`: text, `Html`,
  `json(value)`, `httpResponse(response)`, a Fetch `Response` or nothing. An untagged object such
  as `{ status: 200, foo: 1 }` no longer type-checks; wrap a response in `httpResponse()`.
  `defineComponent` returns an `httpResponse()` result. The creator generates `HandlerResponse`
  for `ComponentHandler`, `LinkHandler`, `LifecycleHandler` and `WebhookHandler`. Run
  `--regenerate` to update `src/generated/handlers.ts`.
- A subclass of `Addon` or `ClockifyAddon` can declare `route` and `identify`, as with 1.4.0. The
  router keeps its request-ID routing in ECMAScript private members, so `handle()` never calls a
  `route` or `identify` member of the subclass.
- When `--spec` or `generateFromSpec` refuses a directory that holds files the generator does not
  own, the `E_SPEC_TARGET` message names the first five of them, relative to the directory, and
  counts the rest. Before, it named only the directory.
- The 413, 400 and 500 that the Fetch, Node and Express adapters answer themselves, for a body over
  `maxBodyBytes`, a malformed length or request target, or an error in `handle()` or in sending its
  response, carry `strict-transport-security` from an HTTPS origin, like every other answer. Before,
  they had no HSTS header.
- The 503 that `serve()` answers before its add-on starts, the 503 of a Worker that cannot start
  once its configuration resolves, and an Express error passed to `next(error)` carry
  `strict-transport-security` from an HTTPS origin. Before, they had no HSTS header.
- Readiness and the Studio leave Node's `--trace-warnings` hint out of a crash reason whatever the
  Node executable is called. Before, the hint showed when the executable was not named `node`.
- Readiness and the Studio also leave a Node warning with a code, such as
  `(node:1) [DEP0040] DeprecationWarning: …`, out of a crash reason. Before, the warning took the
  place of the add-on's own stderr lines.
- `@apet97/clockify-addon-sdk/define` exports `JobOptionsOverride`, the type of
  `RuntimeEnv.jobOptions`.

## 1.4.0 - 2026-11-30

This version was never published. The first release with these changes is 2.0.0.

### Added

- Manifest schema `1.5.1` (`ClockifyManifest.v1_5_1Builder()`, `generated.v1_5_1`), matching the
  official Java SDK 1.5.8 and the live Clockify schema endpoint.
- `validateClockifyMarketplaceRules()`, `normalizeClockifyManifestSchemaVersion()`, and the
  standalone, tree-shakable `finalizeClockifyAddon()`.
- `registerVerifiedComponent()`, `registerVerifiedLifecycle()`,
  `registerVerifiedInstalledLifecycle()`, `registerVerifiedWebhook()`, and
  `registerHealthEndpoint()` on `ClockifyAddon`.
- `ClockifyInstallationRecord.backendUrl`, `createClockifyInstallationWebhookTokenLookup()`, and
  `ClockifyAddonClient.fromInstallation()`.
- `claimState()` with `acquired`, `in_progress`, and `completed` results, plus
  `distinguishInProgress` for `runClockifyIdempotentWebhook()`.
- `createClockifyComponentHtmlResponse()`, `escapeClockifyHtmlText()`, `CLOCKIFY_WINDOW_EVENTS`,
  `createClockifyDateFormatter()`, `normalizeClockifyWebhookPath(path, { baseUrl })`, and
  `signTestToken(..., { includeExpiration: false })`.
- Creator options `--schema-version`, `--key`, `--name`, and `--plan`; generated projects accept
  injected dependencies and include `.gitignore`, `/healthz`, and graceful shutdown.
- `npm run verify:formal`: bounded checks against the real source plus a pinned TLC model of the
  webhook lease protocol.
- The `repo/no-after-use-effect` lint rule across all four code areas.

### Fixed

- Encrypted saves snapshot their input before encoding, so webhook credentials cannot be persisted
  in plaintext. Loads reject rows for another installation. New `v2` envelopes authenticate the
  installation metadata, and legacy `v1` envelopes still decode.
- Webhook leases snapshot their options and generate a unique owner per attempt. Durations must be
  positive safe integers.
- Client aborts and timeouts now cover SDK-owned body reads. Late responses are cancelled,
  replayable bodies are snapshotted before the first attempt, and empty `updateSettings()`
  responses succeed.
- Unknown request paths no longer grow the router's cache. A registration that cannot update the
  manifest leaves no route behind. Blank fixed webhook tokens are rejected at startup.
- CSP exact-origin validation rejects wildcard hosts.
- Generated Node projects start without a `.env` file. Worker names are valid Wrangler names, and
  scaffolding never overwrites files that already exist.
- Nine relative links in the packaged SDK docs now resolve.

## 1.3.1 - 2026-09-06

- Node request-target parsing now accepts only origin-form paths (`/path`), rejecting empty,
  relative, query-only, wildcard, and non-HTTP targets before URL normalization.
- Encrypted installation-store decode observers can no longer change the fail-closed `null` result
  when an observer throws. Rotating token codecs retain both decode failures in an `AggregateError`
  without mutating either original error.
- Lifecycle payload guards reject blank identifiers and credentials, and encrypted loads validate
  decoded installation context before returning it.
- Route registration rejects authority-like, query, fragment, backslash, and control-character
  paths that cannot be represented consistently by HTTP pathname adapters.
- Refreshed `jose` and SDK tooling dependencies, plus transitive overrides for `fast-uri`, `nanoid`,
  and `qs`; the full dependency audit is clean.
- Enforced client timeouts even when an injected fetch implementation ignores `AbortSignal`, and
  kept caller abort reasons intact.
- Recursively redacted nested `authToken` values, preserved oversized-fetch errors when stream
  cleanup fails, and validated Node body-limit options before request-target parsing.
- Rejected persisted installation URLs with credentials, queries, or fragments, and rejected
  malformed stored webhook descriptors before exposing them to application code.
- Hardened the creator against invalid options, unsafe package/Worker names, and invalid Node
  ports; generated Worker verification now requires actual manifest arrays and `PORT=0` logs the
  port selected by the operating system.

## 1.3.0 - 2026-08-09

- Omitted raw request bytes and native host request objects from `onError` context, and identified
  Express adapter failures with `express-adapter` instead of `router`. Unstructured string and
  binary request bodies are now redacted, and JSON array bodies keep their shape.
- Validated in-memory idempotency retention bounds, pruned expired leases during TTL-backed
  operations and size checks, and kept one FIFO position per completed key. Webhook execution now
  preserves the original work error when lease cleanup also fails and avoids a duplicate release
  attempt after a release error.
- Added `normalizeClockifyWebhookPath()` and used it in generated all-features projects so stored
  lifecycle webhook tokens match normalized route paths.
- Made `/ui` accept real DOM document roots, export `isClockifyAdminRole()` without exposing the
  broader request-wire declaration surface, and honor explicit date, time, and style options.
- Made `ClockifyAddonClient` reject redirects without forwarding `X-Addon-Token`, and honor the
  `AbortSignal` passed to `request()`. Retry-delay failures now propagate once, non-replayable read
  bodies do not retry, response cleanup cannot block progress, and safe requests retry only
  transient HTTP statuses. Retry delays also honor `X-RateLimit-Reset`. Generic requests now accept
  encoded `URLSearchParams` through `options.query`.
- Corrected the documented `resolveClockifyApiBaseUrl()` fallback behavior.

## 1.2.0 - 2026-08-07

- Compared webhook and lookup-token secrets with a constant-time equality check instead of `===`,
  closing a timing side-channel; captured the signature header once before verification so the
  compared value cannot change between the check and the comparison.
- Added an opt-in `requireExpiration` verification option (component/webhook) and reused it during
  webhook verification instead of layering a second check afterward.
- Rejected Node/Fetch requests carrying a folded duplicate `Content-Length` header
  (e.g. `"10, 10"`) instead of accepting the ambiguous value.
- **Behavior change:** `parseHttpRequestTarget` now throws on a `//`-prefixed request target
  instead of silently treating it as `http://localhost//...`. Node adapters now return `400`
  instead of `404` for these requests. The Express adapter now maps this rejection to a plain
  `400` response _without_ invoking `onError`/`next(e)` — this also changes the pre-existing
  absolute-form (`scheme://...`) case, which previously reached the generic error path.
- **Behavior change:** `assertInstallationContext` now also validates `asUser`, `addonUserId`
  (non-empty), and `apiUrl` (must parse as a URL and pass the HTTPS-or-loopback-HTTP check) before
  an `INSTALLED` payload is stored. A payload that previously stored successfully with a malformed
  `apiUrl`/`asUser`/`addonUserId` now throws instead.
- **Behavior change:** the `createClockify*Setting` factories (`Number`, `Checkbox`, `Link`,
  `DropdownSingle`, `DropdownMultiple`, `UserDropdownSingle`, `UserDropdownMultiple`) now throw
  `ValidationException` for a wrong-typed default/options value instead of accepting it silently.
- **Behavior change:** `registerCustomSettings` is now idempotent like other manifest
  registrations — an identical redeclaration is a no-op instead of throwing, while a conflicting
  path or an overwrite of prior structured settings now throws instead of silently replacing them.
- **Behavior change:** `isJsonBody` now classifies a `Date` instance as a JSON body, so a `Date`
  response/request body now serializes as its ISO string instead of the engine's default
  `toString()` output.
- **Behavior change:** `resolveClockifyApiBaseUrl` now falls back to `backendUrl` when `apiUrl` is
  absent or blank instead of returning `undefined`.
- **Behavior change:** a `429` response is no longer retried when the request body is a
  non-replayable stream, since replaying it would send a truncated or empty body.
- **Note (deliberate, narrower than a behavior change):** trimming and filtering blank values from
  split header values means a `clockify-signature` value like `"validJWT, "` now yields a single
  token instead of a two-element array that hit the `ambiguous-signature` rejection. The JWT still
  has to verify and the token still has to match exactly, so this does not weaken verification; it
  is documented here because it is a visible narrowing of what previously counted as ambiguous.
- Extended `ClockifyAddonClient` retry handling: canceled discarded retries' response bodies before
  replacing the intended result, raced the retry delay against the caller's `AbortSignal`, honored
  the RFC 7231 HTTP-date form of `Retry-After` (capped at 30s), stripped any incoming
  `Authorization` header before setting `x-addon-token`, and wrapped a malformed JSON response in a
  clear error instead of letting `response.json()`'s raw `SyntaxError` propagate.
- Bounded `InMemoryClockifyIdempotencyLeaseStore`'s completed-entry set with `maxCompletedEntries`
  (FIFO eviction) and `completedTtlMs`, and added `size()` for test/ops visibility.
- Added a `constant-time.ts` shared helper (`constantTimeEqual`) and covered canonical/noncanonical
  IPv6 loopback hostname spellings (bracketed and unbracketed) with a dedicated test file.
- Documented `ClockifyAddonHttpError` and `ClockifyAddonClient` rejection shapes, the Express
  adapter's body-limit delegation, and the synthetic `Allow` header behavior in `handle()`.

## 1.1.0 - 2026-08-07

- Kept documentation verification deterministic by excluding Git-ignored local memory, worktree,
  prompt, and upstream-reference Markdown from the active repository document set.
- Closed a webhook timing oracle by verifying the signed JWT before comparing the fixed expected
  token, and removed a redundant second verification on the lookup-token path.
- Split comma-joined duplicate header values before verification and rejected Node requests with a
  duplicate `Content-Length` header, closing a request-smuggling class of ambiguity.
- Rejected client path segments that decode to `.`/`..`, and rejected absolute-form
  (`scheme://...`) Node request targets.
- Redacted headers, query strings, and bodies before `onError` reporters see a request; added
  `onError` support to the Express adapter.
- Hardened installation-store base64 encode/decode with a `Buffer` fast path and an explicit guard
  when `globalThis.crypto.getRandomValues` is unavailable; added `createRotatingClockifyTokenCodec`
  for encryption-key rotation without a forced re-encrypt migration.
- Made manifest/webhook/lifecycle registration atomic: a route only appears in the manifest after
  it binds, and an identical re-registration is a no-op instead of a conflict.
- Moved `ajv`/`ajv-draft-04` to devDependencies; the packed SDK's production dependency tree is now
  `jose` alone.
- Memoized per-path allowed methods instead of rescanning every request; dropped an unnecessary
  Fetch body stream clone.
- Added `isJsonBody` narrowing that excludes `Map`/`Set`/`Date`/`RegExp` and other class instances
  from the JSON-body fast path.
- Added an `onRetry` observer hook to `ClockifyAddonClient` and an `AllowedMethodsByPath` cache
  cleared on registration.
- Deprecated the legacy `/adapters` aggregate export in favor of the runtime-specific subpaths.
- Added `ClockifyManifest.builder()` as a canonical alias for `v1_5Builder()`; the webhook wrapper
  now fails fast on misconfiguration at construction and reports lookup-token misses through
  `onError` before returning 401.
- Expanded `testing/index.ts` with request/payload builder helpers
  (`createTestComponentRequest`, `createTestLifecycleRequest`, `createTestWebhookRequest`,
  `buildInstalledPayload`).
- Added `isAddonInputError` and clarified the absolute-path validation error message.
- Fixed `applyClockifyLanguage`'s multi-underscore locale conversion and `formatClockifyDate`'s
  crash on a malformed locale; documented `createClockifyHtmlResponse`'s default
  `frame-ancestors 'none'` deny-all.
- Generated a Worker-runtime `wrangler.toml` (`main`, `compatibility_date`, project name) in the
  creator scaffold so `wrangler dev`/`wrangler deploy` work without extra flags.
- Aligned the engine floor to Node `>=22.13.0` across both packages and documentation.
- Documented deferred/out-of-scope findings instead of rushing unjustified changes: bundle-size
  debt, pagination/rate-limit guidance for `ClockifyAddonClient.request()`, and public-key rotation.
- Recorded documented Java/TypeScript SDK behavioral divergences in the parity checklist.
- `verify:dist` now walks the portable ESM entry's relative-import closure to catch a `node:*`
  leak into the runtime-neutral graph.
- Made `verifyClockifyLifecycleRequest` default `requireExpiration` to `false`: the `INSTALLED`
  payload's `authToken` does not expire per the Marketplace auth docs, and requiring `exp` by
  default rejected legitimate lifecycle requests. `verifyClockifyComponentRequest` keeps the
  strict default for interactive, short-lived tokens.
- Added an optional `onDecodeError` callback to `wrapClockifyInstallationStoreWithEncryption` so a
  corrupt-decode event (wrong key, tampering) is observable instead of looking identical to "no
  installation" — `load()` still fails closed to `null` either way.
- Documented why manifest validation stays opt-in via `createValidatedClockifyAddon` rather than
  running inside the `ClockifyAddon` constructor: forcing it broke two official Clockify example
  manifests that fail this SDK's own schema validator for reasons unrelated to routing.
- Added tunnel guidance (`ngrok`/`cloudflared`) to the getting-started guide and SDK README
  quick-start — Clockify cannot reach `localhost`, and neither doc previously said so.
- Warned on the three insecure examples (`express-basic`, `fetch-basic`, `custom-settings`) that
  skip verifying Clockify's signed `auth_token`, and switched `expense-webhook` from the internal
  `generated.v1_5.*` accessors to the canonical `ClockifyWebhook.v1_5Builder()` export.
- Added `jose`'s MIT notice to `THIRD_PARTY_NOTICES.md` — the SDK's one runtime dependency was
  undocumented there — and extended the packed-consumer check to assert it ships.
- Added a commented `runClockifyIdempotentWebhook` recipe to the generated all-features webhook
  handler, and a liveness/readiness/`SIGTERM`-drain recipe to the deployment guide.
- Recorded the remaining Java-parity rows (lifecycle-token expiration, `scopes` and
  `component.label` requiredness drift across schema versions) and expanded the previously thin
  "TS Extensions" list.
- Vendored Clockify manifest schema 1.6 (additive over 1.5: the `TIME_OFF_REQUEST_STARTED` webhook
  event and the `timeentries.action.uiblocks` component type). Added `ClockifyManifest.v1_6Builder()`
  and the matching per-model `v1_6Builder()` factories alongside the existing 1.2–1.5 versions; the
  canonical `.builder()` alias stays on 1.5. `npm run verify:schema-live` now passes against the
  live Clockify endpoint.
- Applied `npm audit fix` for three pre-existing transitive dev-only advisories (`brace-expansion`,
  `fast-uri`, `postcss`): all three moved by a patch version within their existing majors. The
  packed production dependency tree (`jose` alone) already had 0 vulnerabilities.
- Added `withClockifyHandler()` as an additive unified alternative to the `withClockify*` wrappers:
  it normalizes every verification kind (`verified`, `component`, `lifecycle`, `installed`,
  `statusChanged`, `settingsUpdated`, `deleted`, `webhook`) to one `(request, context)` handler
  signature. No existing wrapper's signature changed. `ClockifyHandlerContext<Kind>` is
  parameterized on the discriminant, so the four lifecycle-payload kinds keep required
  `claims.workspaceId`/`claims.addonId` and their exact matched `payload` type instead of widening
  to the union a naive unification would produce. Documented the wire → header → wrapper → handler
  mapping in `addon-sdk/docs/api-reference.md`.
- Narrowed generated `Record<string, any>` component `options` fields to `Record<string, unknown>`
  across schema versions 1.2–1.6 by fixing the emitter in `generate-clockify-manifest.ts`. Added a
  runtime `typeof` guard to `createClockifyTextSetting` so a JavaScript (non-TS-checked) caller
  passing a non-string `value` gets a `ValidationException` instead of a silently malformed
  manifest.
- Added `@deprecated` naming aliases `verifyComponentToken`, `verifyLifecycleToken`, and
  `verifyWebhookToken` for `verifyClockifyComponentRequest`, `verifyClockifyLifecycleRequest`, and
  `verifyClockifyWebhookRequest`. Additive only — each alias is a direct reference to its canonical
  function, and no call site in this package switched to an alias. Documented the wire → header →
  helper table in `addon-sdk/docs/token-validation.md`.
- Renamed `addon-sdk/examples/` to `addon-sdk/snippets/` and documented the directory as copy-in
  reference code rather than standalone runnable projects — each file imports `../../src` directly
  and has no `package.json` of its own. The packed tarball's `files` array never listed this
  directory, so publication is unaffected.
- Refreshed all 13 captured `MARKETPLACE_DOCS/` snapshots from a 2026-08-07 re-scrape of Clockify's
  developer docs and added `MARKETPLACE_DOCS/14-manifest.md` for a previously-uncaptured upstream
  page. Documented that Clockify's live schema endpoint now also serves an intermediate `1.5.1`
  schema this SDK does not vendor a dedicated builder for.
- Fixed `addon-sdk/docs/api-reference.md`'s wire → header → wrapper → handler table, which named
  headers that do not exist on the wire (`X-Clockify-Signature`, `X-Clockify-Lifecycle-Token`,
  `X-Clockify-Webhook-Event-Token`); the real names are `clockify-signature`,
  `clockify-webhook-event-type`, and `x-addon-lifecycle-token`.
- Removed `docs/superpowers/**` (past-session planning records, not customer-facing) and the
  orphaned, stale `docs/product-surface.json`.

## 1.0.5 - 2026-07-14

- Reorganized active documentation into a builder-first journey with separate SDK reference and
  maintainer ownership boundaries.
- Added runtime- and feature-aware README output to generated creator projects.
- Added a repository documentation verifier for active links and anchors, required builder
  navigation, paired agent guidance, and configured stale claims.
- Replaced runtime AJV compilation with deterministic standalone Draft-04 validators so generated
  Worker projects execute under real `workerd` without string code generation.
- Executed all four packed Node/Worker scaffold variants, hardened detached Wrangler process-group
  cleanup, and expanded syntax-aware bundle inspection for indirect and aliased code generation.
- Corrected builder, lifecycle, client, routing, storage, migration, publication, and maintainer
  guidance against current source, package contents, and executable behavior.

## 1.0.4 - 2026-07-14

- Accept `http://127.0.0.1` and `http://[::1]` `backendUrl` values in
  `ClockifyAddonClient`, matching the canonical loopback policy used by the claim-derived URL
  resolvers while rejecting noncanonical raw spellings.
- Reject empty, `.`, and `..` client path segments that previously collapsed into a different
  endpoint during URL normalization, before fetch or retry handling begins.
- Apply the bounded exponential backoff when a retryable response omits or blanks the `Retry-After`
  header instead of retrying immediately; preserve an explicit numeric zero delay.

## 1.0.3 - 2026-07-14

- Fail closed when raw webhook verification lacks a fixed stored token or nonblank signed
  installation context, and require wrappers to configure exactly one fixed or lookup token source.
  Callers that previously omitted a token source must now pass `expectedWebhookAuthToken` to the raw
  verifier or configure one fixed/lookup source on the wrapper.
- Validate `ClockifyAddonClient` `timeoutMs` as an integer from 1 through 2,147,483,647.
- Accept claim-derived API/report URLs only when they are absolute HTTPS URLs or canonical loopback
  HTTP URLs without credentials, query strings, or fragments; reject embedded credentials in direct
  client `backendUrl` configuration.
- Cancel discarded retry response bodies before backoff without letting cleanup failures replace the
  intended retry.
- Refresh `typescript-eslint` to 8.64 while retaining TypeScript 6 and Node 22 ambient types.

## 1.0.2 - 2026-07-13

- Add deterministic root release-tool lint, formatting, and focused registry verification tests.
- Tolerate bounded npm propagation delay after publication while keeping release preflight and
  registry failures fail-fast.
- Await Node and Express integration-test server shutdown and verify the focused suites repeatedly.
- Refresh compatible development tooling, keep TypeScript 6 and Node 22 ambient types, and pin the
  source-development floor to Node 22.13.0.
- Derive current release documentation checks from the two workspace manifests and synchronize
  maintainer guidance. This maintenance release does not change the public runtime API.

## 1.0.1 - 2026-07-12

- Correct post-publication security, architecture, and migration guidance.
- Add version-aware npm release preflight and exact-registry consumer verification.

## 1.0.0 - 2026-07-12

- Published `@apet97/clockify-addon-sdk` and `create-clockify-addon` as public npm packages.

- Made the root entrypoint runtime-neutral and added granular Node, Express, Fetch, client, and UI
  subpaths.
- Added draft-04 manifest validation, hardened browser responses, fail-closed public origins,
  encrypted installation storage with caller-qualified generation deletes, webhook idempotency
  leases, and stricter token profiles.
- Added Marketplace-specific add-on API transport and an exact-origin iframe bridge.
- Added `create-clockify-addon` with packed creator/SDK Node/Worker scaffold verification and
  Marketplace coverage documentation.
- Prevented duplicate manifest descriptors by making registrations reuse identical predeclared
  entries, initialize omitted schema-optional arrays, and reject conflicting same-path declarations
  before router or manifest mutation.
- Added strict creator parsing for Node/Worker and minimal/all variants, split import-safe add-on
  construction from runtime bootstraps, shipped typed ESM declarations and a real workspace test,
  and made the packed scaffold gate execute all four variants plus Worker Wrangler dry-runs.
- Aligned malformed Node and Fetch `Content-Length` handling at HTTP 400 without error reporting,
  applied declared-length checks to every Fetch method, preserved repeated leading slashes through
  Node and Express-fallback request parsing, rejected custom overrides of SDK-managed CSP
  directives, and constructed JSON headers directly.
- Documented that Clockify `DELETED` payloads carry no installation generation, so unqualified
  uninstall cleanup is unconditional even though the store supports caller-qualified guards.
- Recorded the final-SHA `e74e1f7` authenticated install, component, webhook, and uninstall receipt,
  including exact developer-workspace iframe-origin enforcement and complete disposable cleanup.

- Added Express adapter coverage for array-valued query params and primitive response bodies.
- Added Clockify add-on registration coverage for schema-valid manifests whose optional descriptor
  arrays are absent.
- Added Node `http` adapter preflight rejection for requests whose declared `content-length`
  exceeds `maxBodyBytes`, matching Fetch adapter body-limit behavior before routing.
- Added router coverage and docs for exact path matching: child paths such as `/hooks/abc` do not
  match a handler registered at `/hooks`.
- Updated SDK dev tooling for the accepted ESLint, Prettier, and Vite Dependabot lane.
- Added verified request wrapper helpers for component, lifecycle, installed lifecycle, and webhook
  handlers.
- Added typed structured-setting helper creators for the common Clockify setting types.
- Added release readiness documentation and package metadata checks.

- Provides typed Clockify manifest builders for schema versions 1.2, 1.3, 1.4, and 1.5.
- Provides a framework-neutral add-on router plus Node `http`, Express-like, and Fetch adapters.
- Provides RS256 Clockify token verification helpers, lifecycle payload guards, vendored manifest
  schema provenance, generated-output drift checks, package consumer smoke tests, and source package
  docs.
