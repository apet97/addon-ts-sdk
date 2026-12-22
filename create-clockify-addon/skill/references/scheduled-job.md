# Add a scheduled job

Add a job with `every` set to a period. Each period the SDK starts it once for each active installation, with the installation token. A run uses the job ID as its subject ID and does not start while the previous run is open. Jobs need a SQL store. See the [job fields](spec.md#job).

```json
{
  "jobs": {
    "digest": {
      "every": "day",
      "uses": ["users.list"]
    }
  }
}
```

On Node, `serve` checks for due jobs every 5 minutes. `schedule`: Start due scheduled jobs on a timer, or only when the application calls addon.runSchedules(). Default: timer. Give your own call the time for which you planned it, `addon.runSchedules({ now })`. Without `now`, a job can start up to 60 s before its period ends. On Workers, the cron trigger in `wrangler.toml` checks for them: `crons = ["*/5 * * * *"]`. `npm run ready` fails when you change it to a trigger that does not keep the period of each job.

What a period promises:

- The period counts from the check that started the last run, so an hourly job starts every hour, however long a run takes. A failed or interrupted run counts as a run.
- A job starts at the first check at or after the end of its period, so it starts less than 5 minutes late.
- Processes that share a database count from the same check, and one of them starts the job. Each process reads the clock of its machine. When the clocks of two machines differ, a job can start early by that difference, and by up to 1 s when a machine corrects its clock. So keep the clocks in sync.
- A run that is still open at the end of its period is not started a second time. The next run starts at the first check after it ends.
- While no process runs, no job starts. After that the job runs once and not once for each missed period. So let a run find its work by reading what is due, and never count runs to measure time.
- A period has no time of day. For a report at 08:00 in the user's time zone, run every hour or more often, and let the run decide with `ctx.now()` whether the report is due and not yet sent.
- Clockify can refuse the requests of one record for good. Go over records with `forEachRecord(users, async (user) => { … })` from `@apet97/clockify-addon-sdk/define`: the others still get their turn, and the run then ends as failed.
- To act on something that happens at any minute, such as a timer that has run for 12 hours (`stop-timer.md`), take a short period. It acts up to one period late. Each run costs its Clockify calls for each installation.

On Workers, Cloudflare ends a run that goes over a limit. One run of the cron trigger starts the due jobs of all installations, so they share the limits:

| In one run                                                                                            | Paid plan | Free plan |
| ----------------------------------------------------------------------------------------------------- | --------- | --------- |
| [D1 queries](https://developers.cloudflare.com/d1/platform/limits/)                                   | 1,000     | 50        |
| [Requests](https://developers.cloudflare.com/workers/platform/limits/) to Clockify and other services | 10,000    | 50        |
| Values (`?`) in one query                                                                             | 100       | 100       |
| Minutes                                                                                               | 15        | 15        |

The kit's own queries count too: `ctx.clockify` makes some for each request. So a job with a few queries for each person passes its tests and breaks off in a workspace of 300 people. The local database does not count them. Keep the number of queries independent of the number of people:

- Read with one query for all people, not with one query for each.
- Write a page of rows with one `ctx.fencedAtomic([...])`. Cloudflare counts a batch as one query, however many statements it holds.
- Give a run a part of the work, such as the 100 people that wait longest, and store what is done. A short period, such as `5 minutes`, does the rest.

The SDK stops the open run after 850 of the 1,000 queries and starts no more jobs. The run stops at its next request to Clockify, `ctx.deliver`, `ctx.processRow`, `ctx.fence` or `ctx.fencedAtomic`, and ends as `interrupted`. At the next check the jobs that waited longest start first, so every installation gets its turn, and the log says how many wait. A run that `ctx.deliver`, `ctx.processRow` or a projection moved forward goes on at that check. Any other run starts again after its period, and the log names the job: store how far it came and begin there.

One run of the trigger serves about 75 installations whose job sends no request to Clockify, and about 40 when it sends ten: the SDK spends 11 queries on a job, 12 when it calls Clockify, and one on each request. When jobs wait at every check, let the trigger run each minute, `crons = ["* * * * *"]`, or take a longer period.

The handler type is `JobHandler<"jobs.<id>">`. Return a JSON value; the SDK stores it as the result in the receipt of the run. A receipt stays for 7 days. After that, the next run of the job deletes it. So keep data that you need later in a table of your own.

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
- `settings`: The managed setting values. A field without a saved value has its declared value.
- `workspaceId`: The workspace ID from the verified Clockify token.
- `addonId`: The add-on ID from the verified Clockify token.
- `clockify`: The Clockify operations in `uses`, for this workspace. A component, a view and an action call with the viewer's token, and so with the viewer's rights. A webhook, a lifecycle hook, a job and a link page call with the installation token. `installed` and `deleted` have no client. Another operation throws `BridgeGuardError`.
- `storage`: JSON storage confined to this installation. Uninstall deletes it.
- `now`: The time in milliseconds since the epoch, on the add-on's clock (the `now` given to `instantiate`): the real time in production, Clockify's time under `checkInvariants` and the local host. Read the time here, not from `Date.now()` or `new Date()`, so that tests run the handler at the dates they choose. A reading of Clockify is as old as its request: to compare which state is newer, take the time before the read.
- `outside`: The services in `outside` of the spec, by ID, such as `ctx.outside.mail.fetch("/search", init)`. A job sends them messages with `ctx.deliver`. There is no other way to call a host outside Clockify. The generated context types them with `WithOutside`; without a declaration there is nothing to call.
- `variables`: The operator's values of `variables` in the spec, by name, checked at startup. Never log a secret one.
- `jobs`: Start this installation's declared jobs and read their subjects.
- `links`: Signed links to this installation's public link pages.
- `secrets`: The secrets of this installation that a person types or the add-on makes, encrypted at rest. Keep a signing secret, a bot token or a private address here, not in a table or in `storage`. Uninstall deletes them. A value that the operator sets for every installation is a variable, not one of these.
- `deliver`: Send one message to a service in `outside` of the spec, by its ID: `ctx.deliver("hook", { id, to, body })`. The kit stores the message before the first send, and sends the same text again when it is safe. Each call sends at most once and never waits, so call it for each message that is not final in every scheduled run. The decision `delivery.lostAnswer` in the spec says what happens after a lost answer. The generated context names the services with `WithOutside`; without a declaration there is nothing to send to.
- `progress`: Record how far this run has come. `jobs.progress(subjectId)` reads the latest report of the current run.
- `subjectId`: The subject ID given to `start`, a random UUID when it gave none, or the job name for a scheduled run.
- `kind`: The kind given to `start`, else the job's own kind.
- `data`: The data that `start` stored when it created the subject.
- `sleep`: Wait `ms` milliseconds on the add-on's clock (the `now` given to `instantiate`), checking the fence every ten seconds and at the end. Throws as `fence` does when the run loses its job. Pass it as `sleep` to the peer's `createClockifyLag`, so read-backs wait on the same clock.

```ts
import type { JobHandler } from "../generated/handlers.js";

// ctx.clockify is bound to this workspace, so leave out workspaceId. Parameters, `?` when optional:
//   ctx.clockify.users.list({ "include-roles", email?, "project-id"?, status?, "account-statuses"?, name?, "sort-column"?, "sort-order"?, … })
//     Helper: const managersOf = await projectManagers(ctx.clockify); const { people, standIn } = managersOf(projectId);
//     projectManagers comes from "@apet97/clockify-addon-sdk/define". It gives who manages a project. The owner and the admins stand in for a project without a manager.
//     Helper: const names = await userNames(ctx.clockify);
//     userNames comes from "@apet97/clockify-addon-sdk/define". It gives a Map from user ID to a name that no other person has. People who left are in it, because their entries still count. For the people who work here now, use listAll(ctx.clockify.users.list, { status: "ACTIVE", "include-roles": false }).
const handler: JobHandler<"jobs.digest"> = () => undefined;
export default handler;
```

The signed test runs each scheduled job and checks that it succeeds. `npm run studio` starts due jobs, or starts them as if a period had passed. For a long job, read `background-job.md`.
