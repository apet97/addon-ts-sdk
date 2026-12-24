# What a handler gets in `ctx`

The type of the handler says which of these it has. The generator writes that type into each new handler file.

## In every handler

- `workspaceId`: The workspace ID from the verified Clockify token.
- `addonId`: The add-on ID from the verified Clockify token.
- `clockify`: The Clockify operations in `uses`, for this workspace. A component, a view and an action call with the viewer's token, and so with the viewer's rights. A webhook, a lifecycle hook, a job and a link page call with the installation token. `installed` and `deleted` have no client. Another operation throws `BridgeGuardError`.
- `settings`: The managed setting values. A field without a saved value has its declared value.
- `jobs`: Start this installation's declared jobs and read their subjects.
- `links`: Signed links to this installation's public link pages.
- `storage`: JSON storage confined to this installation. Uninstall deletes it.
- `now`: The time in milliseconds since the epoch, on the add-on's clock (the `now` given to `instantiate`): the real time in production, Clockify's time under `checkInvariants` and the local host. Read the time here, not from `Date.now()` or `new Date()`, so that tests run the handler at the dates they choose. A reading of Clockify is as old as its request: to compare which state is newer, take the time before the read.

## In some handlers

- `publicOrigin` (webhook; page, view and action; lifecycle; link page): The add-on's public base URL, which the manifest gives as `baseUrl`.
- `parentOrigin` (webhook; page, view and action; lifecycle): The exact Clockify origin that frames the add-on pages.
- `claims` (webhook; page, view and action; lifecycle): The claims of the verified Clockify token.
- `request` (webhook; page, view and action; lifecycle; link page): The request: method, path, headers, query and body.
- `db` (webhook; page, view and action; lifecycle; link page): The add-on's SQL database, or `undefined` with the memory store.
- `outside` (webhook; page, view and action; job; lifecycle): The services in `outside` of the spec, by ID, such as `ctx.outside.mail.fetch("/search", init)`. A job sends them messages with `ctx.deliver`. There is no other way to call a host outside Clockify. The generated context types them with `WithOutside`; without a declaration there is nothing to call.
- `variables` (webhook; page, view and action; job; lifecycle): The operator's values of `variables` in the spec, by name, checked at startup. Never log a secret one.
- `secrets` (webhook; page, view and action; job; lifecycle): The secrets of this installation that a person types or the add-on makes, encrypted at rest. Keep a signing secret, a bot token or a private address here, not in a table or in `storage`. Uninstall deletes them. A value that the operator sets for every installation is a variable, not one of these.

## Only in a webhook handler

- `payload`: The delivery body, decoded for this event. A body that does not decode gets HTTP 400 before the handler runs.
- `event`: The event from the verified `clockify-webhook-event-type` header.
- `receivedAt`: When the delivery arrived, on the clock of `now()`. Clockify documents that it sends a refused delivery again up to four times, the last one 72 hours later. When this handler failed for it before, this is the time of the first attempt that failed.

## Only in a page, view and action handler

- `userId`: The Clockify user who opened the page, from the verified token.
- `body`: The request body, after `parseBody` or the `body` declaration when the route has one. A throw from `parseBody` answers HTTP 400.
- `query`: The query parameters: the declared ones checked and converted (a bad one answers HTTP 400), otherwise the first value of each.
- `params`: The `:name` segments of the route path, such as `jobId` for `/api/sweeps/:jobId`.
- `timeZone`: The IANA time zone that the viewer's token names, or UTC when it names none, as for a workspace owner. `viewerCalendar` gives the zone of every viewer.
- `days`: The instants that bound the calendar days `from` through `to` (inclusive, YYYY-MM-DD) in `timeZone`, or in `ctx.timeZone` without it. Pass the zone of `viewerCalendar` for the viewer's days. A bad day or `to` before `from` throws HttpError 400.

## Only in a job handler

- `fence`: Check ownership at this instant. The check and a later write cannot be atomic; use `fencedAtomic` for database writes. Throws `JobFenceError` with the reason `lost-lease`, `installation-removed`, `shutting-down` or `query-limit`.
- `writeFence`: Pass this hook to the Clockify bridge to check each transport write. It throws as `fence` does.
- `fencedAtomic`: Apply these statements to `db` in one transaction that also checks ownership. While this run owns the job, all commit and the rows of each statement return. Otherwise none commits and it throws `JobFenceError`.
- `processRow`: Send at most once for each row key. Use the stored marker for read-back. Rows past `maxConcurrentRows` wait in a queue of `maxQueuedRows`; a full queue rejects with `RangeError`.
- `releaseRow`: Reopen a `created` or `refused` row of this subject, so the next `processRow` with that key takes a new marker and sends once more. Use it only when the target is confirmed gone or the refusal was fixed. Returns false, and changes nothing, for a row that is missing, in progress, pending or `possibly-committed`. Throws as `fence` does.
- `subject`: The subject as this run started: its state, revision, generation and data.
- `db`: The SQL database that holds the job tables.
- `store`: Create, read and move subjects, and read their rows and receipts.
- `owner`: The lease owner ID of this run.
- `receiptId`: The ID of the receipt that stores this run's outcome.
- `deliver`: Send one message to a service in `outside` of the spec, by its ID: `ctx.deliver("hook", { id, to, body })`. The kit stores the message before the first send, and sends the same text again when it is safe. Each call sends at most once and never waits, so call it for each message that is not final in every scheduled run. The decision `delivery.lostAnswer` in the spec says what happens after a lost answer. The generated context names the services with `WithOutside`; without a declaration there is nothing to send to.
- `progress`: Record how far this run has come. `jobs.progress(subjectId)` reads the latest report of the current run.
- `subjectId`: The subject ID given to `start`, a random UUID when it gave none, or the job name for a scheduled run.
- `kind`: The kind given to `start`, else the job's own kind.
- `data`: The data that `start` stored when it created the subject.
- `sleep`: Wait `ms` milliseconds on the add-on's clock (the `now` given to `instantiate`), checking the fence every ten seconds and at the end. Throws as `fence` does when the run loses its job. Pass it as `sleep` to the peer's `createClockifyLag`, so read-backs wait on the same clock.

## Only in a lifecycle handler

- `payload`: The verified lifecycle payload.

## Only in a link page handler

- `subject`: The one subject that the link acts on.
- `expiresAt`: When the link stops working, in milliseconds since the epoch. `Infinity` for a feed link, which works until revoked.
