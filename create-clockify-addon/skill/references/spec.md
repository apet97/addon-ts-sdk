# Spec fields

`addon.spec.json` has these fields. The schema `node_modules/create-clockify-addon/addon.spec.schema.json` holds the same text for editor completion. IDs start with a letter and have up to 64 letters, digits, `_` or `-`.

## Spec

| Field                        | Type                                                       | Meaning                                                                                                                                                                         |
| ---------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `$schema`                    | text                                                       | The path to this schema. Editors use it for completion.                                                                                                                         |
| `specVersion`                | `2`                                                        | The version of the spec format. Required.                                                                                                                                       |
| `key`                        | text                                                       | The manifest key of the add-on. Use the key of the add-on in the Developer Portal. Required. 2 to 50 characters.                                                                |
| `name`                       | text                                                       | The add-on name in the manifest. Required. 1 to 50 characters.                                                                                                                  |
| `description`                | text                                                       | The manifest description. The readiness check requires one.                                                                                                                     |
| `iconPath`                   | URL path                                                   | The URL path of the add-on icon. With icon, the default is /icon.svg.                                                                                                           |
| `icon`                       | text                                                       | An SVG file in the project. The add-on serves it at iconPath.                                                                                                                   |
| `schemaVersion`              | `1.2`, `1.3`, `1.4`, `1.5`, `1.5.1`, `1.6`                 | The manifest schema version. Default: `1.6`.                                                                                                                                    |
| `minimalSubscriptionPlan`    | `FREE`, `BASIC`, `STANDARD`, `PRO`, `ENTERPRISE`           | The lowest workspace plan that can install the add-on. The readiness check compares each operation in a uses list with it. Default: `FREE`.                                     |
| `runtime`                    | `node`, `worker`                                           | node serves HTTP from a Node process. worker exports a Cloudflare Worker. Required.                                                                                             |
| `store`                      | `memory`, `sqlite`, `postgres`, `d1`                       | Where the add-on keeps installations, jobs and your tables. memory keeps data only until the process stops. Required.                                                           |
| `scopes`                     | list of text                                               | The manifest scopes. Leave it out to derive the exact set from the uses lists.                                                                                                  |
| `acceptUnverifiedOperations` | list of text                                               | Operations in uses lists that have no evidence of add-on token access. List each one to accept it.                                                                              |
| `components`                 | map of ID to [component](#component)                       | Pages that Clockify shows in a frame, by ID. Each ID gets src/handlers/components.<id>.ts.                                                                                      |
| `webhooks`                   | map of ID to [webhook](#webhook)                           | Event subscriptions, by ID. Each ID gets src/handlers/webhooks.<id>.ts. At most 20 entries.                                                                                     |
| `settings`                   | [managed](#managed-settings) or [hosted](#hosted-settings) | A settings form that Clockify shows from the manifest (managed), or a settings page that the add-on serves (hosted).                                                            |
| `actions`                    | [actions](#action-or-view)                                 | POST routes that pages call, by ID. Each ID without start gets src/handlers/actions.<id>.ts.                                                                                    |
| `views`                      | [views](#action-or-view)                                   | GET routes that send data to pages, by ID. Each ID gets src/handlers/views.<id>.ts.                                                                                             |
| `links`                      | [links](#link-page)                                        | Public pages that only a signed link opens, for people without a Clockify account, by ID. Each ID gets src/handlers/links.<id>.ts. A handler makes a link with ctx.links.url(). |
| `lifecycle`                  | [object](#lifecycle)                                       | Handlers that run after the SDK has processed a lifecycle event.                                                                                                                |
| `jobs`                       | map of ID to [job](#job)                                   | Background jobs, by ID. Each ID gets src/handlers/jobs.<id>.ts. Jobs need a SQL store.                                                                                          |
| `migrations`                 | list of [migration](#migration)                            | SQL migrations for your tables. The SDK applies each version once, in order.                                                                                                    |

## Component

| Field         | Type                                                                                                                                                                             | Meaning                                                             |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `type`        | `sidebar`, `widget`, `timeoff.tab`, `schedule.tab`, `approvals.tab`, `reports.tab`, `activity.tab`, `team.tab`, `projects.tab`, `invoices.action`, `timeentries.action.uiblocks` | Where Clockify shows the page. Required.                            |
| `label`       | text                                                                                                                                                                             | The name of the component in Clockify.                              |
| `iconPath`    | URL path                                                                                                                                                                         | The URL path of the component icon. The default is the add-on icon. |
| `options`     | object                                                                                                                                                                           | Other manifest options of the component type.                       |
| `width`       | integer                                                                                                                                                                          | The widget width. Only widgets take a size.                         |
| `height`      | integer                                                                                                                                                                          | The widget height. Only widgets take a size.                        |
| `path`        | URL path                                                                                                                                                                         | The URL path of the page.                                           |
| `uses`        | list of text                                                                                                                                                                     | The Clockify operations that the handler calls.                     |
| `accessLevel` | `ADMINS`, `EVERYONE`                                                                                                                                                             | Who can open the page.                                              |
| `actions`     | [actions](#action-or-view)                                                                                                                                                       | POST routes that the page calls.                                    |
| `views`       | [views](#action-or-view)                                                                                                                                                         | GET routes that the page calls.                                     |

## Webhook

| Field    | Type                             | Meaning                                                                                                                          |
| -------- | -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `events` | event name or list of event name | One event, or a list of up to 20 events, from the event catalog of the installed client. Required.                               |
| `mode`   | `reconcile`, `once`              | reconcile handles changes to one entity and reads its current state. once handles identical payloads once. Default: `reconcile`. |
| `uses`   | list of text                     | The Clockify operations that the handler calls.                                                                                  |
| `path`   | URL path                         | The URL path that receives the deliveries.                                                                                       |

## Action or view

| Field         | Type                                                                                                                                          | Meaning                                                                                                                |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `path`        | URL path                                                                                                                                      | The URL path. The default is /actions/<id>. A :name segment, such as /api/sweeps/:jobId/cancel, arrives in ctx.params. |
| `uses`        | list of text                                                                                                                                  | The Clockify operations that the handler calls.                                                                        |
| `accessLevel` | `ADMINS`, `EVERYONE`                                                                                                                          | Who can call the action.                                                                                               |
| `start`       | text                                                                                                                                          | A job that the action starts. The action then has no handler file.                                                     |
| `query`       | map of ID to `string`, `date`, `number`, `integer`, `boolean`, `string[]`, `string?`, `date?`, `number?`, `integer?`, `boolean?`, `string[]?` | Query parameters that the SDK checks and converts into ctx.query. A bad request gets HTTP 400.                         |
| `body`        | map of ID to `string`, `date`, `number`, `integer`, `boolean`, `string[]`, `string?`, `date?`, `number?`, `integer?`, `boolean?`, `string[]?` | JSON body fields that the SDK checks and converts into ctx.body. A bad body gets HTTP 400.                             |

## Link page

| Field    | Type         | Meaning                                                                                                                                                                                                                                                                                                                                                          |
| -------- | ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `title`  | text         | The page title. The default is the add-on name.                                                                                                                                                                                                                                                                                                                  |
| `path`   | URL path     | The URL path. The default is /links/<id>.                                                                                                                                                                                                                                                                                                                        |
| `uses`   | list of text | The Clockify operations that the page and submit handlers call.                                                                                                                                                                                                                                                                                                  |
| `submit` | boolean      | Accept a same-origin POST from the page. The generator adds src/handlers/links.<id>.submit.ts.                                                                                                                                                                                                                                                                   |
| `feed`   | boolean      | A revocable pull endpoint for tools such as Excel or Power BI instead of a page. A GET with the credential in the key query parameter or an Authorization: Bearer header gets the handler's response (JSON or CSV) as it is. ctx.links.url() makes the URL, which has no expiry; ctx.links.revoke() or a new URL for the same subject stops it. Not with submit. |

## Hosted settings

| Field     | Type                       | Meaning                                         |
| --------- | -------------------------- | ----------------------------------------------- |
| `kind`    | `hosted`                   | The add-on serves the settings page. Required.  |
| `path`    | URL path                   | The URL path of the page.                       |
| `uses`    | list of text               | The Clockify operations that the handler calls. |
| `actions` | [actions](#action-or-view) | POST routes that the page calls.                |
| `views`   | [views](#action-or-view)   | GET routes that the page calls.                 |

## Managed settings

| Field  | Type                | Meaning                                           |
| ------ | ------------------- | ------------------------------------------------- |
| `kind` | `managed`           | Clockify shows a settings form from the manifest. |
| `tabs` | list of [tab](#tab) | The tabs of the settings form. Required.          |

## Tab

| Field      | Type                        | Meaning                        |
| ---------- | --------------------------- | ------------------------------ |
| `id`       | text                        | The tab ID. Required.          |
| `name`     | text                        | The tab name. Required.        |
| `header`   | text or { title }           | A title above the tab.         |
| `settings` | list of [setting](#setting) | The settings in the tab.       |
| `groups`   | list of [group](#group)     | Groups of settings in the tab. |

## Group

| Field         | Type                        | Meaning                              |
| ------------- | --------------------------- | ------------------------------------ |
| `id`          | text                        | The group ID. Required.              |
| `title`       | text                        | The group title. Required.           |
| `description` | text                        | Text below the group title.          |
| `header`      | text or { title }           | A title above the group.             |
| `settings`    | list of [setting](#setting) | The settings in the group. Required. |

## Setting

| Field           | Type                                                                                                                          | Meaning                                                                                    |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `id`            | text                                                                                                                          | The setting ID. It is also its key in ctx.settings. Required.                              |
| `name`          | text                                                                                                                          | The label of the field. Required.                                                          |
| `type`          | `TXT`, `NUMBER`, `DROPDOWN_SINGLE`, `DROPDOWN_MULTIPLE`, `CHECKBOX`, `LINK`, `USER_DROPDOWN_SINGLE`, `USER_DROPDOWN_MULTIPLE` | The field type. It sets the type of value. Required.                                       |
| `accessLevel`   | `ADMINS`, `EVERYONE`                                                                                                          | Who can change the value. The default is ADMINS.                                           |
| `description`   | text                                                                                                                          | Help text for the field.                                                                   |
| `placeholder`   | text                                                                                                                          | Text in the empty field.                                                                   |
| `key`           | text                                                                                                                          | The key of a key-value setting, for example the page that a link value is for.             |
| `required`      | boolean                                                                                                                       | The field must have a value.                                                               |
| `copyable`      | boolean                                                                                                                       | Show a copy button next to the value.                                                      |
| `readOnly`      | boolean                                                                                                                       | Show the value without an editor.                                                          |
| `value`         | JSON value                                                                                                                    | The default value. A TXT or LINK setting may leave it out or give "" for an empty default. |
| `allowedValues` | JSON value                                                                                                                    | The choices of a dropdown.                                                                 |

## Job

| Field                 | Type                                           | Meaning                                                                                                                                                          |
| --------------------- | ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `concurrency`         | `parallel`, `one-per-workspace`, `one-per-job` | parallel sets no limit. one-per-job allows one open run of this job in each workspace. one-per-workspace allows one open run of all such jobs in each workspace. |
| `every`               | `hour`, `day`                                  | Start the job once per hour or day for each active installation.                                                                                                 |
| `kind`                | text                                           | The kind of a started run. The default is the first kind.                                                                                                        |
| `uses`                | list of text                                   | The Clockify operations that the handler calls.                                                                                                                  |
| `states`              | list of text                                   | All states of a custom state table.                                                                                                                              |
| `initial`             | text                                           | The state of a new subject.                                                                                                                                      |
| `open`                | list of text                                   | The states that count as open for the limit.                                                                                                                     |
| `oneOpenPerWorkspace` | boolean or list of text or { job }             | The open-run limit of a custom state table: true, a list of kinds, or { "job": <id> }.                                                                           |
| `moves`               | map of ID to list of text                      | The allowed moves, from each state to a list of states.                                                                                                          |
| `kinds`               | map of ID to [kind](#job-kind)                 | The kinds of run and their states.                                                                                                                               |

## Job kind

| Field         | Type         | Meaning                                                       |
| ------------- | ------------ | ------------------------------------------------------------- |
| `from`        | list of text | The states from which a run of this kind can start. Required. |
| `running`     | text         | The state while the run works. Required.                      |
| `succeeded`   | text         | The state after the run succeeds. Required.                   |
| `failed`      | text         | The state after the run fails. Required.                      |
| `interrupted` | text         | The state after the process stops during the run. Required.   |

## Lifecycle

| Field             | Type     | Meaning                                                                 |
| ----------------- | -------- | ----------------------------------------------------------------------- |
| `installed`       | { uses } | Runs after the SDK stores a new installation.                           |
| `deleted`         | { }      | Runs after the SDK removes the installation. It has no Clockify client. |
| `statusChanged`   | { uses } | Runs after a workspace activates or deactivates the add-on.             |
| `settingsUpdated` | { uses } | Runs after an admin saves the managed settings.                         |

## Migration

| Field         | Type                                                        | Meaning                                                                                              |
| ------------- | ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `version`     | integer                                                     | A unique version. The SDK applies the versions once, in increasing order. Required. 1 to 2147483647. |
| `description` | text                                                        | What the migration changes.                                                                          |
| `statements`  | list of text or { sql, params } or { sqlite, postgres, d1 } | SQL statements: SQL text, SQL with params, or one statement for each store. Required.                |

## Webhook events

`APPROVAL_REQUEST_STATUS_UPDATED`, `ASSIGNMENT_CREATED`, `ASSIGNMENT_DELETED`, `ASSIGNMENT_PUBLISHED`, `ASSIGNMENT_UPDATED`, `BALANCE_UPDATED`, `BILLABLE_RATE_UPDATED`, `CLIENT_DELETED`, `CLIENT_UPDATED`, `COST_RATE_UPDATED`, `EXPENSE_CREATED`, `EXPENSE_DELETED`, `EXPENSE_RESTORED`, `EXPENSE_UPDATED`, `INVOICE_UPDATED`, `LIMITED_USERS_ADDED_TO_WORKSPACE`, `NEW_APPROVAL_REQUEST`, `NEW_CLIENT`, `NEW_INVOICE`, `NEW_PROJECT`, `NEW_TAG`, `NEW_TASK`, `NEW_TIME_ENTRY`, `NEW_TIMER_STARTED`, `PROJECT_DELETED`, `PROJECT_UPDATED`, `TAG_DELETED`, `TAG_UPDATED`, `TASK_DELETED`, `TASK_UPDATED`, `TIME_ENTRY_DELETED`, `TIME_ENTRY_RESTORED`, `TIME_ENTRY_SPLIT`, `TIME_ENTRY_UPDATED`, `TIME_OFF_REQUEST_APPROVED`, `TIME_OFF_REQUEST_REJECTED`, `TIME_OFF_REQUEST_STARTED`, `TIME_OFF_REQUEST_UPDATED`, `TIME_OFF_REQUEST_WITHDRAWN`, `TIME_OFF_REQUESTED`, `TIMER_STOPPED`, `USER_ACTIVATED_ON_WORKSPACE`, `USER_DEACTIVATED_ON_WORKSPACE`, `USER_DELETED_FROM_WORKSPACE`, `USER_EMAIL_CHANGED`, `USER_GROUP_CREATED`, `USER_GROUP_DELETED`, `USER_GROUP_UPDATED`, `USER_JOINED_WORKSPACE`, `USER_UPDATED`, `USERS_INVITED_TO_WORKSPACE`.
