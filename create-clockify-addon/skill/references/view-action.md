# Write a view or an action

Let the SDK check the request. Do not parse it in the handler.

## The fields of a request

- Declare `"query": { "start": "date", "end": "date", "top": "integer?" }` on a view or action, and `"body": { "from": "date", "userIds": "string[]" }` on an action. `ctx.query` and `ctx.body` hold the typed values. A missing or malformed field answers 400 with `{ errors: { <field>: <message> } }`.
- The types are `string`, `date` (a real YYYY-MM-DD day), `number`, `integer`, `boolean` and `string[]`. Add `?` when a person can leave the field empty: `string` refuses an empty text, and `string?` gives `undefined`. A `string[]` with one item is cut at its commas, because a text box sends one item. So give a multiple choice IDs as its values, or read it with `parseForm`.
- Declare each field that the handler needs: the kit drops a field that `body` does not declare (`E_BODY_UNDECLARED`). A button sends no fields.
- For a form with a `secret` field, leave `body` out, because the box that clears the secret cannot be declared. `parseForm` then checks every field.
- An action with no required field gets a generated button, unless your code names its path, as your own form does. After you draw such a form, run `npm run regenerate`.
- A view or action path can name segments, such as `"/api/sweeps/:jobId"`. `ctx.params.jobId` holds the decoded segment. A component, settings or webhook path cannot, because Clockify calls it at its exact path.

## Who can call it

- A request without a token answers 401. A request from another origin, or without the same-origin headers of the page (`Origin` on a POST, `Sec-Fetch-Site: same-origin` on a GET), answers 403. So a plain `curl` with a token gets 403: test the route as `offline-test.md` shows.
- `accessLevel: "ADMINS"` lets the owner and the admins in and answers 403 to others. Do not check `ctx.claims.workspaceRole` (`OWNER`, `ADMIN`, `REGULAR_USER`) again. For the owner alone, set `ADMINS` and answer 403 unless `ctx.claims.workspaceRole === "OWNER"`. `people.md` shows a view for team managers.
- A page with `accessLevel: "EVERYONE"` answers 200 to each person, because Clockify shows its tab to everybody. When only some people can use it, the page says who, and its views and actions answer 403.

## Errors

- `throw new HttpError(404, "No such sweep.")` answers `{ "error": "No such sweep." }` with that status.
- A Clockify call for a record that does not exist answers 404 `{ "error": … }` by itself, so `await ctx.clockify.projects.get({ projectId })` needs no `try`. Clockify answers an unknown or malformed ID with HTTP 400 code 501, such as `Project doesn't belong to Workspace`, and only rarely 404. The SDK treats both as not found.
- For your own message, catch and test `await isClockifyNotFound(error)` from `@apet97/clockify-addon-sdk/clockify115`. It also knows a malformed ID, which the SDK does not send. The error has `statusCode`, not `status`.

## Approved and locked time

Clockify itself protects this time, so an add-on that changes or deletes entries needs no check of its own before the click:

- In an approved week, an update by anybody and a deletion by the member get a 403 with code 4005. Before the lock date, a change by anybody but the owner and the admins gets a 403 with code 1003.
- Send the change, and let the error pass, or throw `result.error` of `writeOnce`. The kit answers that the time is approved or locked, and who can help. For your own text, `classifyClockifyFailure(error)` from `@apet97/clockify-addon-sdk/clockify115` gives `{ kind: "forbidden", reason: "approved" }` or `"locked"`.
- Do not read `approvals.list` for this. A member may not, it needs the plan STANDARD, and a copy that a job keeps is old.
- `isLocked` of an entry shows a locked one before the click. No field shows an approved one, so a page cannot leave out its button.
- A week that is only submitted can still be changed.
- Nobody has measured whether Clockify refuses the owner's deletion of an approved entry. An add-on that deletes entries for others, or in a job, reads `approvals.list` first.
- For a rule, a step of `checkInvariants` makes such time: `await world.approve(userId, at)` approves the person's week with that instant, and `world.lock(until)` sets the lock date. Both return `false` where the world cannot have it, such as on the plan FREE. Setting `isLocked` of an entry changes nothing.

## Read and write Clockify

- An update such as `tags.update` or `projects.update` is a PUT: it replaces the record, and Clockify refuses a tag without its name. Build the body from the record that you read, with the helper that the stub names: `ctx.clockify.tags.update({ tagId: tag.id, body: tagUpdate.body(tag, { archived: true }) })`, with `tagUpdate` from `@apet97/clockify115-sdk/updates`. What a body leaves out can be lost, and the answer is still 200: `timeEntries.update` without `end` turns a finished entry into a running timer, and `tasks.update` without `assigneeIds` and `userGroupIds` removes the assignees of the task.
- Some PATCH calls replace a whole list or group too: `projects.updateMemberships` with one member removes all others, and a list built again from the user IDs clears the rates of each member. `npm run verify` refuses a body that leaves out what Clockify then resets (`E_PARTIAL_UPDATE`).
- Read time entries with `for await (const entry of timeEntriesIn(ctx.clockify, window, { userId, types: ["REGULAR"] }))` from `@apet97/clockify-addon-sdk/define`, with `timeEntries.listForUser` in `uses`. The loop gets each finished entry of working time that starts in the window, which `ctx.days(from, to, timeZone)` or `dayWindow(from, to, timeZone)` builds. Read entries this way (`time-checks.md` says why). Without `userId` it reads every user, with `users.list` in `uses` too. `local-time.md` has the rules for days.
- `listAll(ctx.clockify.tags.list)` reads every page or throws. `verify` refuses a direct list call that reads only the first page (`E_FIRST_PAGE`). The lists of invoices, expenses and time off hold their rows inside an object: `listAll(({ page, "page-size": size }: PaginatedRequest) => mapPage(ctx.clockify.invoices.list({ page, "page-size": size }), (answer) => answer.invoices ?? []))`, with `mapPage` and `PaginatedRequest` from `@apet97/clockify115-sdk/iter`.
- For a report, use `projectNames`, `workspaceCurrency`, `entryHours`, `round(value, 2)` and `csv(header, rows, { filename })`.
- For money, keep one total for each `hourlyRate.currency`: a client can have its own currency. `workspaceCurrency` is only the default.

## Days

`ctx.days(from, to)` gives `{ start, end }` instants for the calendar days `from` through `to` in the zone of the viewer's token (`ctx.timeZone`). The token of a workspace owner names no zone, and then both are UTC. For the days of the viewer, write `const { timeZone } = await viewerCalendar(ctx.clockify, ctx.claims)` and `ctx.days(from, to, timeZone)`, with `users.getCurrentUser` in `uses`. For a fixed zone, pass its name, such as `"UTC"`. `npm run spec:check` refuses `ctx.days(from, to)` when `period.timeZone` in the spec has an answer. A bad day or a reversed range answers 400.
