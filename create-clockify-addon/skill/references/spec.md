# Spec fields

`addon.spec.json` has these fields. The schema `node_modules/create-clockify-addon/addon.spec.schema.json` holds the same text for editor completion. IDs start with a letter and have up to 64 letters, digits, `_` or `-`, unless the field shows another pattern.

`spec-parts.md` has the webhook event names and the parts that the links below name.

## Spec

- `$schema` (text): The path to this schema, for editor completion.
- `specVersion` (`2`): The version of the spec format. Required.
- `key` (text): The manifest key: the key of the add-on in the Developer Portal. Required. 2 to 50 characters.
- `name` (text): The add-on name in the manifest. Required. 1 to 50 characters.
- `description` (text): The manifest description. The readiness check requires one.
- `iconPath` (URL path): The URL path of the add-on icon. With icon, the default is /icon.svg.
- `icon` (text): An SVG file in the project. The add-on serves it at iconPath.
- `schemaVersion` (`1.2`, `1.3`, `1.4`, `1.5`, `1.5.1`, `1.6`): The manifest schema version. Default: `1.6`.
- `minimalSubscriptionPlan` (`FREE`, `BASIC`, `STANDARD`, `PRO`, `ENTERPRISE`): The lowest workspace plan that can install the add-on. The readiness check compares each uses list with it. A webhook, job, lifecycle hook or link page that adds or changes time entries needs BASIC: it reaches the entries of other people. Default: `FREE`.
- `runtime` (`node`, `worker`): node serves HTTP from a Node process. worker exports a Cloudflare Worker. Required.
- `store` (`memory`, `sqlite`, `postgres`, `d1`): Where the add-on keeps installations, jobs and your tables. memory keeps data only until the process stops. Required.
- `scopes` (list of text): The manifest scopes. Leave it out to derive the exact set from the uses lists.
- `acceptUnverifiedOperations` (list of text): Operations in uses lists that have no evidence of add-on token access. List each one to accept it.
- `components` (map of ID to [component](#component)): Pages that Clockify shows in a frame, by ID. Each ID gets src/handlers/components.<id>.ts.
- `webhooks` (map of ID to [webhook](#webhook)): Event subscriptions, by ID. Each ID gets src/handlers/webhooks.<id>.ts. At most 20 entries.
- `settings` ([managed](spec-parts.md#managed-settings) or [hosted](spec-parts.md#hosted-settings)): A settings form that Clockify shows from the manifest (managed), or a settings page that the add-on serves (hosted).
- `actions` ([actions](#action)): POST routes, by ID. They need no component. When no page calls an action, name its caller in calledBy. Each ID without start gets src/handlers/actions.<id>.ts.
- `views` ([views](#view)): GET routes that return data, by ID. They need no component. Each ID gets src/handlers/views.<id>.ts.
- `links` ([links](spec-parts.md#link-page)): Public pages that only a signed link opens, for people without a Clockify account, by ID. Each ID gets src/handlers/links.<id>.ts. A handler makes a link with ctx.links.url().
- `lifecycle` ([object](spec-parts.md#lifecycle)): Handlers that run after the SDK has processed a lifecycle event.
- `jobs` (map of ID to [job](#job)): Background jobs, by ID. Each ID gets src/handlers/jobs.<id>.ts. Jobs need a SQL store.
- `projections` (map of ID (`^(?!clockify_)[a-z][a-z0-9_]{0,47}$`) to [projection](spec-parts.md#projection)): A local copy of the workspace's time entries, by name. The name is also the table name. The SDK owns the table, its five time-entry webhooks, an hourly reconcile job and the deletes. src/generated/projections.ts exports it for reading. It needs a SQL store. At most one entry.
- `migrations` (list of [migration](spec-parts.md#migration)): SQL migrations for your tables. The SDK applies each version once, in order. Do not change the statements of a version that ran in a database that you keep: the add-on then does not start. Give the change a new version.
- `outside` (map of ID to [outside](spec-parts.md#outside-service)): Each service outside Clockify that the add-on talks to, such as mail, chat or a calendar, by ID. A handler calls it with ctx.outside.<id>.fetch(), and a job sends it messages with ctx.deliver. The proposal shows each one, and a call to any other host is refused.
- `variables` (map of ID (`^[A-Z][A-Z0-9_]{1,63}$`) to [variable](spec-parts.md#operator-variable)): The variables that the operator sets for the add-on itself, by name, such as a license key. Declare a variable of an outside service there instead. The add-on refuses to start with a missing or malformed one. A handler reads them in ctx.variables.
- `decisions` (map of ID (`^[a-z]+\.[A-Za-z]+$`) to [decision](spec-parts.md#decision)): The answers to the questions that the request leaves open, by decision ID, such as period.timeZone. The approval needs an entry for each question. It refuses an open one, as --ready and --deploy do.
- `questions` (map of ID (`^[a-z][A-Za-z0-9]*$`) to [question](spec-parts.md#question)): The questions of this add-on that are not among the decisions, by ID, such as which entries a fix changes. The proposal shows each one with its options. The approval, --ready and --deploy are refused while one is open.

## Component

- `type` (`sidebar`, `widget`, `timeoff.tab`, `schedule.tab`, `approvals.tab`, `reports.tab`, `activity.tab`, `team.tab`, `projects.tab`, `invoices.action`, `timeentries.action.uiblocks`): Where Clockify shows the page. Required.
- `label` (text): The name of the component in Clockify.
- `iconPath` (URL path): The URL path of the component icon. The default is the add-on icon.
- `options` (object): Other manifest options of the component type.
- `width` (integer): The width, for a widget only.
- `height` (integer): The height, for a widget only.
- `path` (URL path): The URL path of the page.
- `uses` (list of text): The Clockify operations that the handler calls.
- `accessLevel` (`ADMINS`, `EVERYONE`): Who can open the page.
- `actions` ([actions](#action)): POST routes that the page calls.
- `views` ([views](#view)): GET routes that the page calls.

## Webhook

- `events` (event name or list of event name): One event, or a list of up to 20 events, from the event catalog of the installed client. Some changes arrive only with another event: a stopped timer sends TIMER_STOPPED, not NEW_TIME_ENTRY. The check names each event that the spec misses. Required.
- `mode` (`reconcile`, `once`): reconcile runs the handler for each change, and it reads the current record. once drops a delivery whose body was handled before: use it only for events that cannot return to an earlier state, such as NEW_TAG or NEW_PROJECT. Default: `reconcile`.
- `without` (map of event to text): The events that the check asks for and this add-on leaves out on purpose, each with the reason. The proposal shows them to the reviewer.
- `uses` (list of text): The Clockify operations that the handler calls.
- `path` (URL path): The URL path that receives the deliveries.

## Action

- `path` (URL path): The URL path. The default is /actions/<id>. A :name segment, such as /api/sweeps/:jobId/cancel, arrives in ctx.params.
- `uses` (list of text): The Clockify operations that the handler calls.
- `accessLevel` (`ADMINS`, `EVERYONE`): Who can call the action.
- `start` (text): A job that the action starts, or `projection.<name>` for the hourly job of a projection. The action then has no handler file.
- `calledBy` (text): Who calls the action when no page of the add-on does, in one sentence. The proposal shows it. Without it, --check reports an action that no page can call. 1 to 500 characters.
- `forOthers` (text): Why every member may change what belongs to another person with the action although Clockify does not check it, in one sentence. The proposal shows it. Without it, --ready refuses an action that does so. 1 to 500 characters.
- `query` (map of ID to `string`, `date`, `number`, `integer`, `boolean`, `string[]`, each also with `?` for optional): Query parameters that the SDK checks and converts into ctx.query. A bad request gets HTTP 400.
- `body` (map of ID to `string`, `date`, `number`, `integer`, `boolean`, `string[]`, each also with `?` for optional): JSON body fields that the SDK checks and converts into ctx.body. A bad body gets HTTP 400. string refuses an empty text, so declare string? for a field that a person may leave empty.

## View

- `path` (URL path): The URL path. The default is /views/<id>. A :name segment, such as /api/sweeps/:jobId, arrives in ctx.params.
- `uses` (list of text): The Clockify operations that the handler calls.
- `accessLevel` (`ADMINS`, `EVERYONE`): Who can call the view.
- `query` (map of ID to `string`, `date`, `number`, `integer`, `boolean`, `string[]`, each also with `?` for optional): Query parameters that the SDK checks and converts into ctx.query. A bad request gets HTTP 400.

## Job

- `concurrency` (`parallel`, `one-per-workspace`, `one-per-job`): parallel sets no limit. one-per-job allows one open run of this job in each workspace. one-per-workspace allows one open run of all such jobs in each workspace.
- `every` (`minute`, `5 minutes`, `10 minutes`, `15 minutes`, `20 minutes`, `30 minutes`, `hour`, `day`): Start the job once per period for each active installation. The period counts from the check that started the last run.
- `kind` (text): The kind of a started run. The default is the first kind.
- `uses` (list of text): The Clockify operations that the handler calls.
- `states` (list of text): All states of a custom state table.
- `initial` (text): The state of a new subject.
- `open` (list of text): The states that count as open for the limit.
- `oneOpenPerWorkspace` (boolean or list of text or { job }): The open-run limit of a custom state table: true, a list of kinds, or { "job": <id> }.
- `moves` (map of ID (`^\S.*$`) to list of text): The allowed moves, from each state to a list of states.
- `kinds` (map of ID (`^\S.*$`) to [kind](spec-parts.md#job-kind)): The kinds of run and their states.
