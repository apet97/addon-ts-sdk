# Set up the workspace at the installation

Do not call Clockify in `lifecycle.installed`: Clockify refuses the new installation token with 401 until the add-on has answered, so the installation fails. It accepts the token 1 to 2 ms after the answer (measured on 2026-12-22 with two installations). Do the work in a job and name it in `start` of `installed`:

```json
{
  "lifecycle": {
    "installed": {
      "start": "setup"
    }
  },
  "jobs": {
    "setup": {
      "uses": ["tags.list", "tags.create"]
    }
  }
}
```

## Rules

- The hook then has no handler file.
- The subject ID is the job ID: when Clockify sends the installation again, only one run is open, and a later installation runs the job again. So make the job safe to repeat.
- A run that returns has finished the set-up. So throw when something is missing, such as a write that `writeOnce` could not apply.
- Give an admin page an action that calls `ctx.jobs.start("setup", { subjectId: "setup" })`. After a repair, an admin starts the job at once, and its success ends the retries. With `start` in the spec of the action, the job runs, but the retries continue.
- In a test, the job runs after `startTwin` has returned. Wait for it before the test adds records: `await twin.finished("setup")`.

## What the SDK does

- When the first call comes before Clockify accepts the token, the SDK sends it again after 100 ms and then after longer pauses, for at most one minute.
- A missing scope ends the run at once, and the error names the scope.
- A run that throws is tried again after about 5 minutes, then after pauses that double, at most once a day, until a run succeeds or the add-on is removed. After a missing scope or plan feature, the next try is one day later.
- When all places for jobs are taken, the job starts when a place is free.
- A stopped process ends the run, and so does a Worker about [30 seconds after its answer](https://developers.cloudflare.com/workers/runtime-apis/context/#waituntil). The SDK starts the job again when the lease of that run is over, at most two minutes later: at the next event of this installation (a page, an action, a webhook or a link) or at the next check of the schedules, every five minutes. The job needs no `every` for that.

## Store something of the installation

Only a handler gets the payload of the installation. To store something from it, leave out `start`, write the handler, and start the job in it with `ctx.jobs.start("setup", { subjectId: "setup" })`. Store it at the start of the job. The SDK does not start that run again when it fails or stops, so give the job `every` too: with `hour` it runs again one hour later.
