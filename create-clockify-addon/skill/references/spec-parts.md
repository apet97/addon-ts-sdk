# Spec fields: settings, links, data and decisions

The parts of `addon.spec.json` that not every add-on has. `spec.md` has the others.

## Link page

- `title` (text): The page title. The default is the add-on name.
- `path` (URL path): The URL path. The default is /links/<id>.
- `uses` (list of text): The Clockify operations that the page and submit handlers call.
- `submit` (boolean): Accept a same-origin POST from the page. With feed, accept a POST from another system, such as the webhook of a CRM or a Slack command, with the same credential as the GET. The generator adds src/handlers/links.<id>.submit.ts.
- `feed` (boolean): A revocable endpoint for another system instead of a page, such as Excel or Power BI. A GET with the credential in the key query parameter or an Authorization: Bearer header gets the handler's response (JSON or CSV) as it is. ctx.links.url() makes the URL, which has no expiry; ctx.links.revoke() or a new URL for the same subject stops it.

## Hosted settings

- `kind` (`hosted`): The add-on serves the settings page. Required.
- `path` (URL path): The URL path of the page.
- `uses` (list of text): The Clockify operations that the handler calls.
- `actions` ([actions](spec.md#action)): POST routes that the page calls.
- `views` ([views](spec.md#view)): GET routes that the page calls.

## Managed settings

- `kind` (`managed`): Clockify shows a settings form from the manifest.
- `tabs` (list of [tab](#tab)): The tabs of the settings form. Required.

## Tab

- `id` (text): The tab ID. Required.
- `name` (text): The tab name. Required.
- `header` (text or { title }): A title above the tab.
- `settings` (list of [setting](#setting)): The settings in the tab.
- `groups` (list of [group](#group)): Groups of settings in the tab.

## Group

- `id` (text): The group ID. Required.
- `title` (text): The group title. Required.
- `description` (text): Text below the group title.
- `header` (text or { title }): A title above the group.
- `settings` (list of [setting](#setting)): The settings in the group. Required.

## Setting

- `id` (text): The setting ID. It is also its key in ctx.settings. Required.
- `name` (text): The label of the field. Required.
- `type` (`TXT`, `NUMBER`, `DROPDOWN_SINGLE`, `DROPDOWN_MULTIPLE`, `CHECKBOX`, `LINK`, `USER_DROPDOWN_SINGLE`, `USER_DROPDOWN_MULTIPLE`): The field type. It sets the type of value. Required.
- `accessLevel` (`ADMINS`, `EVERYONE`): Who can change the value. The default is ADMINS.
- `description` (text): Help text for the field.
- `placeholder` (text): Text in the empty field.
- `key` (text): The key of a key-value setting, for example the page that a link value is for.
- `required` (boolean): The field must have a value.
- `copyable` (boolean): Show a copy button next to the value.
- `readOnly` (boolean): Show the value without an editor.
- `value` (JSON value): The default value. A TXT or LINK setting may leave it out or give "" for an empty default.
- `allowedValues` (JSON value): The choices of a dropdown. When an update drops a choice, or changes the type of a setting, an installation whose saved value does not fit uses the default.
- `fractions` (boolean): A NUMBER setting takes fractions such as 7.5. Without it the add-on refuses a value that is not whole and tells the person why. Set it only when every column and calculation that gets the value can hold a fraction: an INTEGER column cannot.

## Job kind

- `from` (list of text): The states from which a run of this kind can start. Required.
- `running` (text): The state while the run works. Required.
- `succeeded` (text): The state after the run succeeds. Required.
- `failed` (text): The state after the run fails. Required.
- `interrupted` (text): The state after the process stops during the run. Required.

## Projection

- `source` (`timeEntries`): The Clockify records to copy. Required.
- `fields` (list of `projectId`, `taskId`, `billable`, `description`): Columns to keep besides the entry's ID, user, start and end.
- `running` (boolean): true keeps a running timer as a row without an end. false keeps finished entries only. Required.
- `since` ({ days }): The window of the copy. Without it, the copy holds every entry.
- `changed` ({ uses }): Run your code after each delivery, with the row before and after. The generator adds src/handlers/projections.<name>.changed.ts.
- `reconciled` ({ uses }): Run your code in the hourly job after each complete reconcile. The generator adds src/handlers/projections.<name>.reconciled.ts.

## Lifecycle

- `installed` ({ start }): Runs after the SDK stores a new installation. Clockify refuses the new installation token until the add-on has answered, so the hook has no Clockify client. Set up the workspace in a job and name it in `start`.
- `deleted` ({ }): Runs after the SDK removes the installation. It has no Clockify client.
- `statusChanged` ({ uses }): Runs after a workspace activates or deactivates the add-on. Clockify refuses the installation token while the add-on is INACTIVE, so call Clockify only when the payload says ACTIVE.
- `settingsUpdated` ({ uses }): Runs after an admin saves the managed settings.

## Outside service

- `address` ({ url } or { variable } or { typedBy }): Whose address it is. { "url": "https://api.example.com/v1" }: the author fixes it. { "variable": "MAIL_API_URL" }: the operator sets it in this variable. { "typedBy": "ADMINS" }: a person types it in the add-on (ADMINS or EVERYONE), and only public https hosts are called. Required.
- `sends` (list of text): What the add-on sends there, in words for the person who approves it, such as "the name and the hours of each person". Give sends, reads or both.
- `reads` (list of text): What the add-on reads there, in words. Give an example in answers too.
- `answers` (object): Example answers of the service, text or JSON, by a part of the path of a call, such as { "/rates": { "EUR": 0.92 } }. The longest part that the path holds counts, and "" is for every other path. The tests, the local host and --ready give them to the add-on, so a handler that reads the service needs one.
- `variables` (map of ID (`^[A-Z][A-Z0-9_]{1,63}$`) to [variable](#operator-variable)): The variables that the operator sets for this service, by name, such as MAIL_API_KEY. The add-on refuses to start with a missing or malformed one. A handler reads them in ctx.outside.<id>.variables.

## Operator variable

- `type` (`secret`, `email`, `text`): secret is a key or a token, which belongs in a secret store. email is an address, or Name <address>. text is one line of text. Required.
- `description` (text): What the operator sets, in words. Required.

## Migration

- `version` (integer): A unique version. The SDK applies the versions once, in increasing order. Required. 1 to 2147483647.
- `description` (text): What the migration changes.
- `statements` (list of text or { sql, params } or { sqlite, postgres, d1 }): SQL statements: SQL text, SQL with params, or one statement for each store. Required.

## Decision

- `choice` (text): The chosen option of the decision, such as viewer. Required.
- `by` (`answered`, `defaulted`, `open`): answered when the requester gave the answer. defaulted when the author chose for them; reason is then required. open when nobody decided yet: choice is what the code does now. Required.
- `reason` (text): Why this option, in one or two sentences. The proposal shows it to the reviewer. 1 to 500 characters.

## Question

- `question` (text): The question, as a person asks it. Required.
- `options` (map of ID (`^[a-z][a-z0-9-]*$`) to text): What each answer means for the people who use the add-on, by option ID. Required.
- `choice` (text): The option that the code follows. Required.
- `by` (`answered`, `defaulted`, `open`): As in a decision. Required.
- `reason` (text): As in a decision. 1 to 500 characters.

## Webhook events

`APPROVAL_REQUEST_STATUS_UPDATED`, `ASSIGNMENT_CREATED`, `ASSIGNMENT_DELETED`, `ASSIGNMENT_PUBLISHED`, `ASSIGNMENT_UPDATED`, `BALANCE_UPDATED`, `BILLABLE_RATE_UPDATED`, `CLIENT_DELETED`, `CLIENT_UPDATED`, `COST_RATE_UPDATED`, `EXPENSE_CREATED`, `EXPENSE_DELETED`, `EXPENSE_RESTORED`, `EXPENSE_UPDATED`, `INVOICE_UPDATED`, `LIMITED_USERS_ADDED_TO_WORKSPACE`, `NEW_APPROVAL_REQUEST`, `NEW_CLIENT`, `NEW_INVOICE`, `NEW_PROJECT`, `NEW_TAG`, `NEW_TASK`, `NEW_TIME_ENTRY`, `NEW_TIMER_STARTED`, `PROJECT_DELETED`, `PROJECT_UPDATED`, `TAG_DELETED`, `TAG_UPDATED`, `TASK_DELETED`, `TASK_UPDATED`, `TIME_ENTRY_DELETED`, `TIME_ENTRY_RESTORED`, `TIME_ENTRY_SPLIT`, `TIME_ENTRY_UPDATED`, `TIME_OFF_REQUEST_APPROVED`, `TIME_OFF_REQUEST_REJECTED`, `TIME_OFF_REQUEST_STARTED`, `TIME_OFF_REQUEST_UPDATED`, `TIME_OFF_REQUEST_WITHDRAWN`, `TIME_OFF_REQUESTED`, `TIMER_STOPPED`, `USER_ACTIVATED_ON_WORKSPACE`, `USER_DEACTIVATED_ON_WORKSPACE`, `USER_DELETED_FROM_WORKSPACE`, `USER_EMAIL_CHANGED`, `USER_GROUP_CREATED`, `USER_GROUP_DELETED`, `USER_GROUP_UPDATED`, `USER_JOINED_WORKSPACE`, `USER_UPDATED`, `USERS_INVITED_TO_WORKSPACE`.
