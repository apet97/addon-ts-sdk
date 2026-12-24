# Act at an exact time

Use this when an add-on must act at a time that a person chose, to the second. When it can be up to a minute late, a scheduled job with `every: "minute"` is enough (`scheduled-job.md`).

{{json exact}}

Let a scheduled job start a second job shortly before, and let that job wait with `ctx.sleep`. Do not start a timer of your own in `src/index.ts` and do not give `runSchedules` a false time: the tests, `npm run studio` and a Worker do not run that code.

{{handler exact jobs.watch}}

{{handler exact jobs.act}}

The action that stores the plan also starts `act` when the time is near, because `watch` may look only after it.
