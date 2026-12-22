# Add a scheduled job

Add a job with `every` set to `hour` or `day`. Each period the SDK starts it once for each active installation, with the installation token. A run uses the job ID as its subject ID and does not start while the previous run is open. Jobs need a SQL store. See the [job fields](spec.md#job).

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

On Node, `serve` checks for due jobs every 5 minutes. `schedule`: Start due scheduled jobs on a timer, or only when the application calls addon.runSchedules(). Default: timer. On Workers, the cron trigger in `wrangler.toml` starts due jobs: `crons = ["*/5 * * * *"]`.

The handler type is `JobHandler<"jobs.<id>">`. Return a JSON value; the SDK stores it as the result.

- `fence`: Check ownership at this instant. The check and a later write cannot be atomic; use `fencedAtomic` for database writes. Throws `JobFenceError` with the reason `lost-lease`, `installation-removed` or `shutting-down`.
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
- `clockify`: The Clockify operations in `uses`, for this workspace. A component calls with the viewer's token, other handlers with the installation token. Another operation throws `BridgeGuardError`.
- `storage`: JSON storage confined to this installation. Uninstall deletes it.
- `now`: The time in milliseconds since the epoch, on the add-on's clock (the `now` given to `instantiate`): the real time in production, Clockify's time under `checkInvariants` and the local host. Read the time here, not from `Date.now()` or `new Date()`, so that tests run the handler at the dates they choose.
- `jobs`: Start this installation's declared jobs and read their subjects.
- `links`: Signed links to this installation's public link pages.
- `progress`: Record how far this run has come. `jobs.progress(subjectId)` reads the latest report of the current run.
- `subjectId`: The subject ID given to `start`, a random UUID when it gave none, or the job name for a scheduled run.
- `kind`: The kind given to `start`, else the job's own kind.
- `data`: The data that `start` stored when it created the subject.
- `sleep`: Wait `ms` milliseconds on the add-on's clock (the `now` given to `instantiate`), checking the fence at least every quarter second. Throws as `fence` does when the run loses its job. Pass it as `sleep` to the peer's `createClockifyLag`, so read-backs wait on the same clock.

```ts
import type { JobHandler } from "../generated/handlers.js";

// ctx.clockify is bound to this workspace, so leave out workspaceId. Parameters, `?` when optional:
//   ctx.clockify.users.list({ "include-roles", email?, "project-id"?, status?, "account-statuses"?, name?, "sort-column"?, "sort-order"?, … })
//     Helper: const managersOf = await projectManagers(ctx.clockify); const { people, standIn } = managersOf(projectId);
//     projectManagers comes from "@apet97/clockify-addon-sdk/define". It gives who manages a project. The owner and the admins stand in for a project without a manager.
//     Helper: const { people, standIn } = await teamManagers(ctx.clockify, userId);
//     teamManagers comes from "@apet97/clockify-addon-sdk/define". It gives who manages a person, and needs users.findUserTeamManagers and users.list in uses.
//     Helper: const names = await userNames(ctx.clockify);
//     userNames comes from "@apet97/clockify-addon-sdk/define". It gives a Map from user ID to a name that no other person has. People who left are in it, because their entries still count. For the people who work here now, use listAll(ctx.clockify.users.list, { status: "ACTIVE", "include-roles": false }).
const handler: JobHandler<"jobs.digest"> = () => undefined;
export default handler;
```

The signed test runs each scheduled job and checks that it succeeds. `npm run studio` starts due jobs, or starts them as if a period had passed. For a long job, read `background-job.md`.
