# Set up the workspace at the installation

Clockify refuses the new installation token with 401 until the add-on has answered the installation, so a call in `lifecycle.installed` fails the installation. It accepts the token 1 to 2 ms after the answer (measured on 2026-12-22 with two installations).

Do the work in a job and name it in `start` of `installed`:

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

The hook then has no handler file. When the first call of the job comes before Clockify accepts the token, the SDK sends it again after 100 ms and then after longer pauses, for at most a minute. A missing scope ends the run at once, and the error names the scope.

The subject ID is the job ID: when Clockify sends the installation again, one run is open at a time, and a later installation runs the job again. So make it safe to repeat. When all places for jobs are taken, the installation is answered and the job starts when a place is free. A stopped process ends the run, and so does a Worker about [30 seconds after its answer](https://developers.cloudflare.com/workers/runtime-apis/context/#waituntil). The SDK starts the job again when the lease of the ended run is over, at most two minutes later: at the next event of this installation (a page, an action, a webhook or a link) or at the next check of the schedules, which runs every five minutes. The job needs no `every` for that.

A run that throws is tried again in the same way: first after about 5 minutes, then after pauses that double, at most once a day, until a run succeeds or the add-on is removed. A run that returns has finished the set-up, so throw when something is still missing, such as a write that `writeOnce` could not apply. After a missing scope or plan feature the next try comes a day later. So give an admin page an action that calls `ctx.jobs.start("setup", { subjectId: "setup" })`: after the repair an admin starts the job at once, and its success ends the tries. With `start` in the spec of the action, the job runs too, but the tries go on.

When the installation also stores something of its own, store it at the start of the job. Only a handler gets the payload of the installation. For that, leave out `start`, write the handler, and start the job in it with `ctx.jobs.start("setup", { subjectId: "setup" })`. The SDK does not start that run again when it fails or stops. So give the job `every` too: with `hour` it runs again an hour later.
