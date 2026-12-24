# Add a scheduled job

Add a job with `every` set to a period. Each period the SDK starts it once for each active installation, with the installation token. A run uses the job ID as its subject ID and does not start while the previous run is open. Jobs need a SQL store. See the [job fields](spec.md#job).

{{json daily}}

The shortest period is `minute`, on Node and on Workers. For work that must go on all the time, take a job with this period and store how far each run came. A loop or a timer of your own does not stop at an uninstall, and no test runs it.

On Node, `serve` checks for due jobs every {{minutes}} minutes, and each minute when a job has `every: "minute"`. `schedule`: {{schedule}} Give your own call the time for which you planned it, `addon.runSchedules({ now })`. Without `now`, a job can start up to {{margin}} s before its period ends. On Workers, the cron trigger in `wrangler.toml` checks for them: `{{cron}}`, or `crons = ["* * * * *"]` when a job runs each minute. `npm run ready` fails when you change it to a trigger that does not keep the period of each job.

What a period promises:

- The period counts from the check that started the last run, so an hourly job starts every hour, however long a run takes. A failed or interrupted run counts as a run.
- A job starts at the first check at or after the end of its period, so it starts less than {{minutes}} minutes late, and less than one minute late when a job runs each minute.
- Processes that share a database count from the same check, and one of them starts the job. Each process reads the clock of its machine. When the clocks of two machines differ, a job can start early by that difference, and by up to {{step}} s when a machine corrects its clock. So keep the clocks in sync.
- A run that is still open at the end of its period is not started a second time. The next run starts at the first check after it ends.
- While no process runs, no job starts. After that the job runs once and not once for each missed period. So let a run find its work by reading what is due, and never count runs to measure time.
- A period has no time of day. For a report at 08:00 in the user's time zone, run every hour or more often, and let the run decide with `ctx.now()` whether the report is due and not yet sent.
- Clockify can refuse the requests of one record for good. Go over records with `forEachRecord(users, async (user) => { … })` from `@apet97/clockify-addon-sdk/define`: the others still get their turn, and the run then ends as failed.
- To act on something that happens at any minute, such as a timer that has run for 12 hours (`stop-timer.md`), take a short period. It acts up to one period late. Each run costs its Clockify calls for each installation. When that is too late, use `exact-time.md`.
- A page or a message that depends on a job looks the same when the job found nothing and when it failed. So let the page read `(await ctx.jobs.status("<job ID>"))?.state` and say when the last run ended as `failed` or `interrupted`.

On Workers, Cloudflare ends a run that goes over a limit. One run of the cron trigger starts the due jobs of all installations, so they share the limits:

| In one run                                                                                            | Paid plan | Free plan |
| ----------------------------------------------------------------------------------------------------- | --------- | --------- |
| [D1 queries](https://developers.cloudflare.com/d1/platform/limits/)                                   | 10,000    | 1,000     |
| [Requests](https://developers.cloudflare.com/workers/platform/limits/) to Clockify and other services | 10,000    | 50        |
| Values (`?`) in one query                                                                             | 100       | 100       |
| Minutes                                                                                               | 15        | 15        |

The kit's own queries count too: `ctx.clockify` makes some for each request. So a job with a few queries for each person passes its tests and breaks off in a workspace of 300 people. The local database does not count them. Keep the number of queries independent of the number of people:

- Read with one query for all people, not with one query for each.
- Write a page of rows with one `ctx.fencedAtomic([...])`. Cloudflare counts a batch as one query, however many statements it holds.
- Give a run a part of the work, such as the 100 people that wait longest, and store what is done. A short period, such as `minute`, does the rest.

The SDK counts with 1,000 queries on both plans: it stops the open run after 850 and starts no more jobs. The run stops at its next request to Clockify or its next call of `ctx.deliver`, `ctx.processRow`, `ctx.fence`, `ctx.fencedAtomic`, `ctx.storage`, `ctx.secrets`, `ctx.store` or `ctx.db`, and ends as `interrupted`. In a `finally` it can still send a few queries, to store how far it came. At the next check the jobs that waited longest start first, so every installation gets its turn, and the log says how many wait. A run that `ctx.deliver`, `ctx.processRow` or a projection moved forward goes on at that check. Any other run starts again after its period, and the log names the job: store how far it came and begin there.

One run of the trigger serves about 75 installations whose job sends no request to Clockify, and about 40 when it sends ten: the SDK spends 11 queries on a job, 12 when it calls Clockify, and one on each request. When jobs wait at every check, let the trigger run each minute, `crons = ["* * * * *"]`, or take a longer period.

The handler type is `JobHandler<"jobs.<id>">`. Return a JSON value; the SDK stores it as the result in the receipt of the run. A receipt stays for {{receiptDays}} days. After that, the next run of the job deletes it. So keep data that you need later in a table of your own. {{has AddonJobContext}}

{{handler daily jobs.digest}}

## Once for each day, week or month

Store where the next period begins, and let each run go through every period that has ended since, the oldest first. A job that looks only at the newest finished month loses one when no process ran for two months, or when each run failed. `checkInvariants` stops the add-on for ten weeks to try this.

{{handler monthly jobs.report}}

When only the newest period is of use, such as for a weekly mail, skip the others on purpose, and say so in the README. For the days of a user, see `local-time.md`.

The signed test runs each scheduled job and checks that it succeeds. `npm run studio` starts due jobs, or starts them as if a period had passed. For a long job, read `background-job.md`.
