# Production kit

Everything below is built into `defineAddon` from `@apet97/clockify-addon-sdk/define`. It works the
same on Node with SQLite or PostgreSQL and on Cloudflare Workers with D1, and in memory for tests.
An add-on needs no storage, queue or metrics code of its own.

## Storage confined to the installation

Every handler, webhook, lifecycle hook, link page and job gets `ctx.storage`. It reads and writes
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
afterwards, for clean-up outside the database and for tables keyed another way.

If that deletion fails, for example because a table without `workspace_id` still references a row
through a foreign key without `ON DELETE CASCADE`, the error goes to `onError` with source
`"storage"`, the SDK tries again after `onDeleted`, and `DELETED` answers 500. The rows of a
removed installation are deleted again at the next start of the add-on and before the next
`INSTALLED` of that workspace, so a reinstall never sees them. A handler still running across the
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
installations that already exist, so a deploy upgrades stored data for every workspace. A failing
migration is reported to `onError` and retried at the next startup or install.
`AddonInstance.migrateInstallations()` runs the pending ones on demand.

## Request budget and 429 recovery

Clockify allows 50 requests per second for one add-on in one workspace when it calls with
`X-Addon-Token` ([Clockify API, Rate limiting](https://docs.clockify.me/#section/Rate-limiting);
model claim `rate.addon.limit`). Every Clockify call an instance makes for a workspace, from
requests, webhooks, lifecycle hooks and jobs alike, waits for one shared budget, 40 per second by
default (`requestBudget: { perSecond }`, 1 to 50). A 429 pauses that workspace for the wait it asks
for. A job's reads wait out a 429 and try again.

The limit counts every isolate and process of the add-on together, so on D1 and PostgreSQL the
budget is shared through the database by default (`requestBudget: { shared }`). Before each call,
one atomic upsert on the `clockify_addon_request_budget` row of the workspace reserves the next
slot, at least 1001/`perSecond` ms after the previous one from any isolate or process, so
together they stay at `perSecond`. Each Clockify call costs one database write more, and the
servers' clocks must agree to within a few milliseconds. On SQLite and the memory store the
budget is per process: set `shared: true` when several processes use one SQLite file, and give
each memory-store process a share of `perSecond`. The pause after a 429 stays per process. Uninstall
deletes the workspace's row with its other rows.

A write is never sent again after Clockify answered it (AM-4), with one exception: Clockify's own
rate-limit refusal, a 429 whose `message` is "Too many requests!" or "Too many requests", is answered
before the write is applied (measured on app.clockify.me on 2026-11-18 and 2026-11-19: none of the
refused creates landed). Send writes with `writeOnce` from `@apet97/clockify-addon-sdk/define`
instead of a retry loop. After Clockify's own refusal it sends the write again after the
`Retry-After` it names, or 1 s doubling up to 10 s, plus a random jitter of up to half that pause, at most 10 times, checking `beforeResend` and, in
a job, the job's fence before each resend; refused every time, it returns `rate-limited`, which is
safe to send later. It also sends again a request that provably never left the add-on (at most
`attempts` times, default 3). After a 429 with any other body (something in front of Clockify may
answer it after the write was applied), a 5xx, another error reply or a lost answer, it runs your
`readBack` after the model's settle wait (5 s, then 30 s more if the first look finds nothing) and
returns `applied` or `unresolved`; leave an unresolved write to the next reconcile run or report it. In a page or view, pass
`lag: createClockifyLag({ scale: 0 })` (`@apet97/clockify115-sdk/lag`) to look once at once.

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
`create-clockify-addon --check` reports `E_STALE_RESEND` for an update that `writeOnce` or the Clockify
SDK's `runWrite` or `resendRefusedWrite` sends again with an old body. A create needs no `read`.

`beforeResend` runs before each resend too, ahead of `read`, and what it throws ends the helper. A
write through a job's `ctx.clockify` checks the job's fence by itself; for a write sent another way,
pass `beforeResend: ctx.fence`. With `deadline`, no resend starts after that time.

Its reads and resends go through `ctx.clockify`, so they wait for the workspace budget and its
429 pause. A lost job lease, a call outside `uses` and an update body that could not be built
(`UnsafeUpdateError`, before anything was sent) still throw.

To finish with every record right while some writes stay unresolved, reconcile in bounded passes rather
than resending: list the records, send each change still missing with `writeOnce`, then list again
and send only what the fresh read still shows missing. The fresh read decides each new write, so an
update that sets fields is safe to send again when it is still missing; for a create, search for its
marker first. On 2026-12-20 the developer workspace gave no 429 at all under bursts above the
documented limit, so the refusal rule above rests on the production measurement only.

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
- **No waiting in the job.** A call sends at most once. After a 429 the message waits as long as
  `Retry-After` says, else 5 minutes, doubled after each send. A later call for the same ID sends it.
  So call `ctx.deliver` in a scheduled job for each message that is not final.
- **A slow receiver holds up a run once.** A request ends after 10 seconds. The other messages to
  that address then wait too, also when only `readBack` got no answer. Messages to other addresses go
  out. In the next run, a message that waited goes before one that failed.
- **A wrong address loses nothing.** After a redirect, 401, 403, 404 or another answer about the
  address, the message waits with `until: null`. It goes out when the address changes, or when `attempt` rises,
  for example after a person saved the settings again.
- **A 200 can be a failure.** The kit judges an answer by its status. Some services answer 200 for a failure too
  and name it in the body, as the Slack Web API does. `readAnswer` of the message gets the body of a 2xx answer and
  returns `"accepted"`, `{ refused: reason }` or `{ blocked: reason }`. A refused message ends, and a blocked one
  waits with `until: null`. When nobody can read the answer, the message is `unknown`, and the add-on does not send
  it again by itself.
- **A lost answer is a decision.** After a 5xx, a broken connection, no answer or a process that
  stopped during the send, the receiver may have the message. The decision `delivery.lostAnswer` in the spec
  says whether the add-on sends it again (`send-again`) or not (`leave`). With `readBack`, the add-on asks the
  receiver first, unless the address changed since the send: another receiver cannot say what the first one has.
- **A limit.** After 10 sends to one address, or `maxSends`, the add-on stops, and the message waits with
  `until: null`. The same happens with `send-again` when the receiver refuses a repeat, for example with 409.

## Secrets of an installation

`ctx.secrets` keeps the secrets that a person types in the add-on, or that the add-on makes, for one
installation: a signing secret, the token of a bot, a private calendar address. Every handler and job has it.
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

Read it with `ctx.jobs.progress(subjectId)` from a page or action.

## Webhooks: verification, deduplication and replay

The SDK verifies each delivery's signature, event, installation and stored webhook token before
the handler runs, and deduplicates with `mode: "once"` or coalesces with the default
`"reconcile"`. A delivery whose handler throws or answers 5xx is kept with its verified payload.
`AddonInstance.failedWebhooks(identity)` lists them and `replayWebhooks(identity)` runs them again
through the same deduplication; each success is removed.

## Logs and metrics without secrets

```ts
import { jsonLogger } from "@apet97/clockify-addon-sdk/define";
addon.instantiate({ ...env, observe: jsonLogger() });
```

`observe` receives request, Clockify call, rate-limit, lifecycle, webhook, migration and
uninstall events. They hold IDs, paths without query strings, statuses and timings, never tokens,
signatures, headers or bodies. `AddonInstance.metrics()` returns counters, including Clockify
requests per workspace. Errors go to `onError` already redacted.
