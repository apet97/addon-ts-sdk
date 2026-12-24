# Production kit

Everything below is built into `defineAddon` from `@apet97/clockify-addon-sdk/define`. It works the
same on Node with SQLite or PostgreSQL and on Cloudflare Workers with D1, and in memory for tests.
An add-on needs no storage, queue or metrics code of its own.

## Storage confined to the installation

Every handler, webhook, link page, job and lifecycle hook except `onDeleted` gets `ctx.storage`. It reads and writes
JSON values only for the verified workspace and add-on of the request; there is no way to name
another workspace.

```ts
const saved = await ctx.storage.put(
  "mappings",
  sourceId,
  { targetId },
  { expectedRevision: 0 },
);
if (!saved.ok) return; // another delivery created it first
const page = await ctx.storage.list("mappings", {
  prefix: "harvest:",
  limit: 100,
});
```

`expectedRevision: 0` creates only, a positive revision updates only that revision, and no
revision writes unconditionally. Values are at most 1 MiB of JSON. Add your own SQL tables with
`migrations` and `defineInstallationTable` when you need queries that a key-value store cannot do.

## Clean uninstall

On `DELETED` the SDK removes the stored installation and then deletes the installation's rows from
every SQL table that has a `workspace_id` column (and `addon_id`, where present), including your
own tables. It deletes a table before the tables its foreign keys reference. `onDeleted` runs
afterwards, for clean-up outside the database and for tables keyed another way. It has no `ctx.storage`
and no `ctx.secrets`: their values are deleted by then. Keep what the clean-up needs, such as the ID of a
webhook at another service, in an own table without a `workspace_id` column. Read it through `ctx.db`, and
delete the row there. The kit does not encrypt such a table.

If that deletion fails, for example because a table without `workspace_id` still references a row
through a foreign key without `ON DELETE CASCADE`, the error goes to `onError` with source
`"storage"`, the SDK tries again after `onDeleted`, and `DELETED` answers 500. The rows of a
removed installation are deleted again at the next start of the add-on and before the next
`INSTALLED` of that workspace, so a reinstall never sees them. A row whose `workspace_id` is `NULL` belongs
to no installation, so it stays: keep defaults for all workspaces that way. A handler still running across the
uninstall cannot add rows afterwards either: `ctx.storage` is bound to the installation generation
of its request, so once that installation is removed or reinstalled each of its writes throws
`InstallationRemoved` and is reported to `onError` with source `"storage"`.

`AddonInstance.residualData({ workspaceId, addonId })` counts, by table, the rows of every table
in the database that hold the workspace's ID in any column, read from the database's catalogue (and
limited to the add-on where the table has `addon_id`). It is empty after a clean uninstall. A table
keyed by another column name, or a JSON value that names the workspace, still counts. One database
serves one add-on.

## Install-time data migrations

```ts
installMigrations: [
  { version: 1, run: (ctx) => ctx.storage.put("meta", "schema", { version: 1 }) },
  { version: 2, run: async (ctx) => { /* reshape values written by version 1 */ } },
],
```

Each installation runs each version once, in order: at `INSTALLED`, and at startup for
installations that already exist, so a deploy upgrades stored data for every workspace. When several
processes start together, one runs the migration and the others wait for it. When its process ends
midway, another one runs it again after 30 seconds. A failing migration is reported to `onError` and retried at the next startup or install.
`AddonInstance.migrateInstallations()` runs the pending ones on demand.

Saved settings need no migration: when an update does not take a saved value, handlers read the default of that setting,
`onError` hears of it once for each workspace and setting, and the saved value stays for an update that takes it.
A setting with a new ID is another setting: keep the ID and change its name.

## Request budget and 429 recovery

Clockify allows 50 requests per second for one add-on in one workspace when it calls with
`X-Addon-Token` ([Clockify API, Rate limiting](https://docs.clockify.me/#section/Rate-limiting);
model claim `rate.addon.limit`). Every Clockify call an instance makes for a workspace, from
requests, webhooks, lifecycle hooks and jobs alike, waits for one shared budget, 40 per second by
default (`requestBudget: { perSecond }`, 1 to 50). A 429 pauses that workspace for the wait it asks
for. A job's reads wait out a 429 and try again. A request does so only while somebody waits for its answer
([The time of a request](#the-time-of-a-request)).

The limit counts every isolate and process of the add-on together, so on D1 and PostgreSQL the
budget is shared through the database by default (`requestBudget: { shared }`). Before each call,
one atomic upsert on the `clockify_addon_request_budget` row of the workspace reserves the next
slot, at least 1051/`perSecond` ms after the previous one from any isolate or process, so
together they stay below `perSecond`: at 40, a second has 38 slots. A process that is held up, such as one on a busy
machine, sends the request of its slot late. It has one slot at a time, so it adds one request to a second at most.
The database's clock counts, so the servers' clocks need not
agree. Each Clockify call costs one database query, and in a job the same query checks that the run
still owns its job. On SQLite and the memory store the budget is per process:
set `shared: true` when several processes use one SQLite file, and give each memory-store process a
share of `perSecond`. The pause after a 429 stays per process. Uninstall deletes the workspace's row
with its other rows.

A write is never sent again after Clockify answered it (AM-4), with one exception: Clockify's own
rate-limit refusal, a 429 whose `message` is "Too many requests!" or "Too many requests", is answered
before the write is applied (measured on app.clockify.me on 2026-11-18 and 2026-11-19: none of the
refused creates landed). Send writes with `writeOnce` from `@apet97/clockify-addon-sdk/define`
instead of a retry loop. After Clockify's own refusal it sends the write again after the
`Retry-After` it names, or 1 s doubling up to 10 s, plus a random jitter of up to half that pause, at most 10 times, checking `beforeResend` and, in
a job, the job's fence before each resend; refused every time, it returns `rate-limited`, which is
safe to send later. It also sends again a request that provably never left the add-on (at most
`attempts` times, default 3). When Clockify says no (a 4xx with its message, such as 403 "Access Denied"), it returns
`refused` at once, with that `message` and the `statusCode`. Nothing was applied, and the same write is refused again
until something changes in Clockify. Somebody else can have made the same change, so `readBack` looks once before that.
After a 429 with any other body (something in front of Clockify may
answer it after the write was applied), a 5xx, a timeout or a lost answer, it runs your
`readBack` after the model's settle wait (5 s, then 30 s more if the first look finds nothing) and
returns `applied` or `unresolved`; leave an unresolved write to the next reconcile run or report it.
`ctx.clockify` checks each write against Clockify's measured input limits
(`@apet97/clockify115-sdk/input-limits`) and does not send one that Clockify is known to refuse, such as a
description of 3,001 characters. `writeOnce` then returns `refused` without a `statusCode`, and a page action
that lets the error through answers 400 with it. With the Clockify SDK's `runWrite`, the outcome is `refused`
with the reason `not-sent`, and `inputRefusalOf(outcome.error)` gives the message. The same input is refused
again, so do not send it later.

```ts
import { writeOnce } from "@apet97/clockify-addon-sdk/define";
import { timeEntryUpdate } from "@apet97/clockify115-sdk/updates";

const get = () => ctx.clockify.timeEntries.get({ timeEntryId });
const result = await writeOnce(
  (entry) =>
    ctx.clockify.timeEntries.update({
      timeEntryId,
      body: timeEntryUpdate.body(entry, { billable: true }),
    }),
  {
    read: async () => {
      const entry = await get();
      return entry.billable ? undefined : entry;
    },
    readBack: async () => {
      const entry = await get();
      return entry.billable ? entry : undefined;
    },
  },
);
if (result.status !== "applied" && result.status !== "not-needed")
  unresolved.push(timeEntryId); // reconcile later; never resend here
```

`read` runs directly before each send, the first one included, and the write gets what it returns. A
resend can come most of a minute after the first send, and a person can change the record in that
time: a body from before the wait would overwrite the change. When `read` returns `undefined`, the
record no longer needs the write, nothing is sent, and the status is `not-needed`.
Let `read` read the record last. Another call after it, such as a look for a tag, can wait most of a
minute too. When such a call needs a value of the record, read the record once more after the call.
`create-clockify-addon --check` reports `E_STALE_RESEND` for both: an update that `writeOnce` or the
Clockify SDK's `runWrite` or `resendRefusedWrite` sends again with an old body, and another call
between the read and the update. A create needs no `read`, except the start of a timer.

Three writes do not name the record that they change. The start of a timer ends the one that runs, a stop ends
whichever runs, and the delete of an invoice line names a position. In the pause after a rate limit the person can start
another timer, and a repeated write would end that one. So `ctx.clockify` and `ClockifyAddonClient` send these writes
once, and their error says that nothing was applied and which record to read first. `writeOnce` sends them again only with
a `read` that looks at that record. Without it, it returns `rate-limited` or `not-sent` after one send. It recognizes the
three writes only when they go through one of these two clients, so with a client that you made yourself, always give
`read`. For a start, `read` returns `undefined` while a timer runs, and anything else when none does:

```ts
const running = () =>
  ctx.clockify.timeEntries.listForUser({ userId, "in-progress": true });
const started = await writeOnce(
  () =>
    ctx.clockify.timeEntries.createForUser({
      userId,
      // Clockify keeps whole seconds.
      start: new Date(ctx.now()).toISOString().slice(0, 19) + "Z",
    }),
  {
    read: async () => ((await running()).length ? undefined : "no timer runs"),
  },
);
```

For a stop, use `stopTimer`, which does the same. When such a write was refused, a job decides again in its next run, and
a page action tells the person.

A person who deletes or changes an entry decides from what a page showed. Somebody can change the entry before the click,
for example a custom field that the page does not show. `entryFingerprint(entry)` is a short text that changes with every
field that a person can edit. Put it into a hidden field beside the entry, and compare it in `read`, directly before the
write:

```ts
import {
  entryFingerprint,
  recordOrGone,
  writeOnce,
} from "@apet97/clockify-addon-sdk/define";

// The page has hidden({ id: "seen", value: await entryFingerprint(entry) }) beside the entry's ID.
const { timeEntryId, seen } = ctx.body;
const result = await writeOnce(
  () => ctx.clockify.timeEntries.delete({ timeEntryId }),
  {
    read: async () => {
      const entry = await recordOrGone(() =>
        ctx.clockify.timeEntries.get({ timeEntryId }),
      );
      return entry && (await entryFingerprint(entry)) === seen
        ? entry
        : undefined;
    },
    extractId: false,
  },
);
// "not-needed": the entry is gone, or somebody changed it after the person looked. Say so on the page.
```

A job needs `writeOnce` for each write that Clockify applies again when it comes again, such as a create or
`balances.update`: the job runs again after an error, and a sent write whose answer was lost would happen twice. Store
which writes were sent, so that the next run leaves them out. A webhook has the same problem, because Clockify sends a
failed delivery again. `writeOnce` in its handler helps only when an answer is lost. So let the handler insert a row with
a unique key (`ON CONFLICT DO NOTHING`), which also covers two deliveries at the same time, and start a job that sends the
write. In a job, send a new record with `ctx.processRow`, which stores the key before the send. `--check` reports such a
write of a job, a webhook or an incoming call without a helper as `E_BARE_WRITE`.

An update replaces the record, or a whole list such as the members of a project. Clockify resets what the body leaves
out, and its answer does not say so: `projects.update` with a name and a rate makes the project private and not
billable. Build each body from the record with the helper of `@apet97/clockify115-sdk/updates` that the handler stub
names. `--check` reports a body that leaves out such a field as `E_PARTIAL_UPDATE`. At run time `checkInvariants`,
`npm run ready` (`updates.kept`) and the generated end-to-end test compare the record before and after each update, and
fail when a field changed that the body does not name. A test of your own finds the same texts in `twin.updates.lost`.

`beforeResend` runs before each resend too, ahead of `read`, and what it throws ends the helper. A
write through a job's `ctx.clockify` checks the job's fence by itself; for a write sent another way,
pass `beforeResend: ctx.fence`.

Its reads and resends go through `ctx.clockify`, so they wait for the workspace budget and its
429 pause. A lost job lease, a call outside `uses` and an update body that could not be built
(`UnsafeUpdateError`, before anything was sent) still throw.

To finish with every record right while some writes stay unresolved, reconcile in bounded passes rather
than resending: list the records, send each change still missing with `writeOnce`, then list again
and send only what the fresh read still shows missing. The fresh read decides each new write, so an
update that sets fields is safe to send again when it is still missing; for a create, search for its
marker first. On 2026-12-20 the developer workspace gave no 429 at all under bursts above the
documented limit, so the refusal rule above rests on the production measurement only.

## The time of a request

Somebody waits for the answer to a request, so the kit gives each request its time once. A wait that would end too late
is not started. A handler passes no deadline and reads no clock for this.

| Who waits | For                                                   | Time | Where the number comes from                                                                                                                   |
| --------- | ----------------------------------------------------- | ---- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| A person  | A page, view, action, link or feed                    | 25 s | The kit's own choice.                                                                                                                         |
| Clockify  | A webhook                                             | 7 s  | Measured on 2026-12-19 in the developer environment: Clockify gave up after 7.4 to 8.3 s in 13 of 13 deliveries, and sent each of them again. |
| Clockify  | `onInstalled`, `onStatusChanged`, `onSettingsUpdated` | 7 s  | Not measured, neither how long Clockify waits nor whether it sends the call again. The kit takes the time of a webhook.                       |
| Nobody    | A job                                                 | None | A job waits as long as Clockify asks. The operator's replay of a stored webhook does so too.                                                  |

The emulator of the test kit ends every request after 30 s. That number ends a test that hangs. It is no measurement of
Clockify, so a webhook that answers after 10 s passes there and fails in Clockify. The kit reports it (see below), and
`twin.errors` shows the report.

What happens when a wait does not fit:

- **A call of Clockify during a longer pause** is not sent. It gets the 429 that caused the pause, with the time that is
  left of it, at once.
- **A read (GET or HEAD) that gets a 429** goes out again after the pause, at most twice, while there is time. A webhook
  does not repeat it: the delivery fails, and Clockify sends it again.
- **A read for a person that Clockify does not answer** ends after 25 s, a report too. A page then says "Clockify did not
  answer this request. Reload this page in 30 seconds." Each read has the whole time for itself. A write is not cut off.
- **`writeOnce`** returns `rate-limited` with `retryAfterMs`, `not-sent` or `unresolved` at once. It leaves out a wait
  before a look that does not fit, and looks without it. When the handler of a page or an action cannot use the outcome,
  let it throw `result.error`: the kit then answers how much is saved and when to try again.
- **The handler of a lifecycle or settings event that fails after a rate limit** reports this to `onError`: "The handler
  of SETTINGS_UPDATED failed after Clockify limited the rate. Let it start a job with ctx.jobs.start, and send each
  write there with writeOnce, which waits and sends it again." When it sent changes before, the report says how many.
- **A handler that takes longer than Clockify waits**, also one that finished, reports the same advice. For a webhook
  this means that Clockify sends the event again although the work is done.

The time ends waits, not work. The kit does not stop a handler that makes many calls without a pause, so work for many
records belongs in a job too.

## When Clockify fails in a route

A page, view, action, link or feed handler lets the error of a failed Clockify call through. The kit answers it, so
write no `catch` for it. An error that a handler throws with the Clockify error as its `cause` counts too.

| What happened                                                                       | Status                                   | `Retry-After`                      |
| ----------------------------------------------------------------------------------- | ---------------------------------------- | ---------------------------------- |
| Rate limit (429)                                                                    | 503                                      | the wait Clockify names, else 30 s |
| Server error (5xx) or no answer                                                     | 503                                      | 30 s                               |
| Either one, after a write that Clockify can have applied, or after `ctx.jobs.start` | 500                                      | none                               |
| No access, or not in the plan (403)                                                 | 403                                      | none                               |
| Token refused (401)                                                                 | 401 for a viewer, 403 for a link or feed | none                               |
| Input that Clockify is known to refuse, so it was not sent                          | 400                                      | none                               |
| No such record                                                                      | 404                                      | none                               |
| Another refusal (such as 400), or an answer that is not complete                    | 500                                      | none                               |

After a write that Clockify can have applied, every text also says how much is saved, what the add-on did not send again
because it got no clear answer, and when Clockify takes requests again. An action that did three of ten changes answers:
"Clockify received too many requests. 3 changes are already saved in Clockify. Check Clockify before you try again, in 30
seconds or later." After `ctx.jobs.start` started a job, the text says that the add-on already started its work. The kit
does not see what a handler writes to `ctx.db` or `ctx.storage`. A handler that changes them and then calls Clockify can
be asked for again with a 503, so make that change safe to repeat, or read from Clockify first.

A machine caller tries a 503 again after the wait. No other answer asks for the same request again. A component page is
a document that says what happened and what to do. Every other route answers `{ "error": "…" }`, and the page script of
the UI blocks shows that text beside the button. `onError` gets each failure except a missing record and refused input.

A write that Clockify refused (its own rate limit or another 4xx answer, but not a 408) changed nothing, so it does not count: an
action whose one write got the rate limit answers 503.
An error of the add-on itself answers 500 with no detail. After a write to Clockify or a started job, the text says so:
"The add-on failed before it finished. 1 change is already saved in Clockify. Check Clockify before you try again." To answer with your own status and text, throw
`new HttpError(status, message)`. Webhooks are different: any failure answers 500 and Clockify delivers again.

## Services outside Clockify

Declare each service in `outside` of the spec: whose address it is, what the add-on sends or reads there, and
the variables that the operator sets. The kit then owns the call: https only, a typed address only on a
public host, no redirect, a deadline and a size limit. A handler has two ways to use the service:

- `ctx.outside.<id>.fetch()` calls it and gives its answer. Use it for a read, and for a call whose answer
  a person waits for.
- `ctx.deliver("<id>", message)` of a job brings a message there, across runs and restarts.

`npm run verify` refuses every other call to a host outside Clockify, a message to a service that the spec
does not declare, and a body or a message for a service without `sends`. It also refuses a send with
`ctx.outside` in a job, a webhook or a lifecycle hook, because nobody sees there that it failed (`E_RAW_SEND`).
When such a handler needs the answer of the service and a repeat does no harm, such as a search by POST, write
`// raw-send: <reason>` above the call. The recipe `outside-service.md` in the project's skill shows both ways,
who gives each value, and how to test them.

## Messages that must arrive

`ctx.deliver` keeps a message in the table `clockify_addon_deliveries` until it is delivered or refused.

```ts
const sent = await ctx.deliver("receiver", {
  id: report.id,
  to: address,
  body: report,
  sign: { header: "x-report-signature", secret },
});
```

- **One text for one ID.** The first call stores the exact body. Every send posts that text, and carries
  the ID in the `idempotency-key` header. The same ID for another service is another message.
- **No waiting in the job.** A call sends at most once. After a 429 the message waits 5 minutes,
  doubled after each send up to 12 hours, or as long as `Retry-After` says when that is longer. A later call for the same ID sends it.
  So call `ctx.deliver` in a scheduled job for each message that is not final. On D1 a job with hundreds of messages to
  send goes on at the next check of the schedules: see [Cloudflare limits](#cloudflare-limits).
- **A slow receiver holds up a run once.** A request ends after 10 seconds. The other messages to
  that address then wait too, also when only `readBack` got no answer. Messages to other addresses go
  out. In the next run, a message that waited goes before one that failed.
- **A wrong address loses nothing.** After a redirect, 401, 403, 404 or another answer about the address or
  the credentials, the message waits as after a 429, so it goes out when the service works again. It goes out at
  once when the address changes, or when `attempt` rises, for example after a person saved the settings again.
- **A 200 can be a failure.** The kit judges an answer by its status. Some services answer 200 for a failure too
  and name it in the body, as the Slack Web API does. `readAnswer` of the message gets the body of a 2xx answer and
  returns `"accepted"`, `{ refused: reason }` or `{ later: reason }`. A refused message ends. With `later`, a later
  run sends the message again, up to the limit below. When nobody can read the answer, the message is `unknown`, and
  the add-on does not send it again by itself.
- **No message stops the others.** A message of more than 1 MiB is `refused` before it is sent.
- **A lost answer is a decision.** After a 5xx, a broken connection, no answer or a process that
  stopped during the send, the receiver may have the message. The decision `delivery.lostAnswer` in the spec
  says whether the add-on sends it again (`send-again`) or not (`leave`). With `readBack`, the add-on asks the
  receiver first, unless the address changed since the send: another receiver cannot say what the first one has.
- **A limit.** After 10 sends to one address, or `maxSends`, the add-on stops, and the message waits with
  `until: null`. The same happens with `send-again` when the receiver refuses a repeat, for example with 409.
  With the usual 10 sends, that is about 33 hours after the first one. When the address comes from the spec or the
  operator, `onError` hears of it, because no admin can correct it. The operator then
  [releases the messages](deployment-and-operations.md#after-the-first-release).

## Secrets of an installation

`ctx.secrets` keeps the secrets that a person types in the add-on, or that the add-on makes, for one
installation: a signing secret, the token of a bot, a private calendar address. Every handler and job except `onDeleted` has it.
The kit encrypts each value with the key that protects the installation token (`ADDON_KEY`), and uninstall
deletes them.

```ts
await ctx.secrets.put("signing", secret);
const saved = await ctx.secrets.get("signing");
await ctx.secrets.delete("signing");
```

Do not keep a secret in a table or in `ctx.storage`. `npm run ready` types a value into each `secret`
form field and fails when a table holds it in plain text.

## Durable jobs with progress

Declare jobs with `jobs`; they need SQL storage. Inside a run, report progress:

```ts
await ctx.progress({
  done: imported,
  total: rows.length,
  message: "Importing entries",
});
```

Read it with `ctx.jobs.progress(subjectId)` from a page or action. Give the `subjectId` of the `jobs.start` call. An ID
that no job has answers `undefined`, as a job that has not started does, so a wrong ID shows nothing. `checkInvariants`
finds it: at the end of each run in which a job reported progress, it opens each page, and it fails when a handler
asked only for IDs that no job has (`INVARIANT_JOB_PROGRESS`). A job that had nothing to report counts, once a step
starts it. When a page shows progress only for a while, let a step open it in that time.

## Cloudflare limits

Cloudflare ends an invocation of a Worker after 1,000 D1 queries on the free plan, and after 10,000 on the paid plan,
where you can raise the limit. The kit counts with 1,000 on both plans. A transaction (`db.batch()`) counts as one query.
Documented: [D1 limits](https://developers.cloudflare.com/d1/platform/limits/), read on 2026-12-24. An invocation is one request, or one run of the cron trigger. Each request to Clockify costs one
query, for the shared request budget. The free plan allows 50 [requests to other services](https://developers.cloudflare.com/workers/platform/limits/)
in an invocation, so an add-on for more than a few people needs the paid plan.

What the kit's work costs in a workspace of 300 people, when Clockify answers after 150 ms. Measured in the emulator;
`addon-sdk/tests/many-people.test.ts` counts it in every run and fails when it grows:

| Work                                                        | Time  | Requests to Clockify | D1 queries |
| ----------------------------------------------------------- | ----- | -------------------- | ---------- |
| A page with everybody's entries of a week (`timeEntriesIn`) | 8.5 s | 302                  | 304        |
| A job that reads everybody's entries and managers           | 8.8 s | 304                  | 315        |
| The first copy of a projection, one entry for each person   | 8.5 s | 302                  | 431        |
| The first copy of a projection, 100 entries for each person | 8.5 s | 302                  | 468        |
| The hourly correction of a projection, when nothing changed | 8.5 s | 302                  | 436        |

In a workspace of 2,000 people the same work needs about 2,000 requests, which take 50 seconds at the kit's 40 requests
a second. So a page cannot read everybody's entries there: let a job or a projection store what the page shows. On a
Worker a job that reads everybody's entries in one run never ends above about 800 people, because it needs more than the
850 queries after which the kit stops it. A projection goes on where it stopped: its first copy of 2,000 people took
four runs in the emulator, which is a quarter of an hour. The detailed report (`clockify.reports.detailed`) needs one
request for each 200 entries, however many people there are.

`ctx.deliver` spends three queries on each message that it sends, one on a message that is not due yet, and none on one
that ended or waits for a person. So one run of a Worker sends about 280 messages, and the next one goes on with the
others: 300 people get one message each in two runs, and 1,000 people in four. The same test counts this, and also that
nobody gets a message twice.

One run of the cron trigger serves all installations of the add-on, one job after the other. After 850 queries the kit
stops the open job and starts no more, so that 150 remain to store how far the job came. The jobs that waited longest
are the first ones at the next check, so every installation gets its turn, and the log says how many wait. A job goes on
at that check when `ctx.deliver`, `ctx.processRow` or a projection moved it forward. Any other job starts over after its
period, and the log names it. So one run of the trigger serves about this many installations with a due job:

| The job in one installation                  | D1 queries | Installations in one run | In an hour |
| -------------------------------------------- | ---------- | ------------------------ | ---------- |
| No request to Clockify                       | 11         | 77                       | 920        |
| 10 requests to Clockify                      | 22         | 38                       | 460        |
| 50 requests to Clockify                      | 62         | 13                       | 160        |
| Everybody's entries and managers, 300 people | 318        | 2                        | 24         |

The queries are measured in the emulator (`addon-sdk/tests/many-installations.test.ts`), for a job that has run before:
its first run costs three fewer. The installations are 850 divided by the queries. The check itself costs one query for
each 100 installations, and one more for each scheduled job. When jobs wait at every check, let the trigger run each
minute, `crons = ["* * * * *"]`, for five times as many runs, or give the job a longer period.

A job that a Worker's page, action or webhook starts has the queries of that request, and stops in the same way.

## Webhooks: verification, deduplication and replay

The SDK verifies each delivery's signature, event, installation and stored webhook token before
the handler runs. The default mode, `"reconcile"`, coalesces overlapping deliveries of one record, and
the handler reads the record again. `mode: "once"` drops a repeated body, so it fits only an event that
cannot return to an earlier state. Deliveries about one record run one after another
([order](webhooks-and-idempotency.md#what-the-sdk-does)). A delivery whose handler throws or answers
5xx is kept with its verified payload, until an attempt succeeds. Clockify documents four repeats: within a minute, after about 11 and 31 more minutes, and
72 hours later. So after an outage of more than about 40 minutes, the lost events come three days later: read the records
in a job, or call `replayWebhooks` for deliveries that the add-on got. `AddonInstance.failedWebhooks(identity)` lists each one with the number of its attempts.
`replayWebhooks(identity)` runs them again through the same deduplication. A replayed delivery leaves the list only
when the handler answers 2xx, so one that the handler refuses each time stays.
The add-on deletes a failed delivery 30 days after its first failure, at its next start or when another webhook fails.
[Run failed webhooks again](deployment-and-operations.md#run-failed-webhooks-again) shows the call on Node and Workers.

## Logs and metrics without secrets

```ts
import { jsonLogger } from "@apet97/clockify-addon-sdk/define";
addon.instantiate({ ...env, observe: jsonLogger() });
```

`observe` receives request, Clockify call, rate-limit, lifecycle, webhook, migration,
uninstall and job-progress events. They hold IDs, paths without query strings, statuses and timings, never tokens,
signatures, headers or bodies. `AddonInstance.metrics()` returns counters, including Clockify
requests per workspace. Errors go to `onError` already redacted.
