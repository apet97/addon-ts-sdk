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

`ctx` has `subject`, `db`, `store`, `owner`, `receiptId`, `settings`, `workspaceId`, `addonId`, `clockify`, `jobs`, `subjectId`, `kind`, `data`.

- `fence`: Check ownership at this instant. The check and an external write cannot be atomic.
- `writeFence`: Pass this hook to the Clockify bridge to check each transport write.
- `processRow`: Send at most once for each row key. Use the stored marker for read-back.
- `links`: Signed links to this installation's public link pages.

```ts
import type { JobHandler } from "../generated/handlers.js";

const handler: JobHandler<"jobs.digest"> = () => undefined;
export default handler;
```

The signed test runs each scheduled job and checks that it succeeds. `npm run studio` starts due jobs, or starts them as if a period had passed. For a long job, read `background-job.md`.
