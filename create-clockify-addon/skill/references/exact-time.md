# Act at an exact time

Use this when an add-on must act at a time that a person chose, to the second. When it can be up to a minute late, a scheduled job with `every: "minute"` is enough (`scheduled-job.md`).

```json
{
  "actions": {
    "plan": {
      "body": {
        "id": "string",
        "at": "string"
      },
      "calledBy": "A script of the team."
    }
  },
  "jobs": {
    "watch": {
      "every": "5 minutes"
    },
    "act": {}
  }
}
```

Let a scheduled job start a second job shortly before, and let that job wait with `ctx.sleep`. Do not start a timer of your own in `src/index.ts` and do not give `runSchedules` a false time: the tests, `npm run studio` and a Worker do not run that code.

```ts
import type { JobHandler } from "../generated/handlers.js";

/** The next run starts at most 10 minutes after this one. */
const SOON = 10 * 60_000;

const handler: JobHandler<"jobs.watch"> = async (ctx) => {
  let after: string | undefined;
  do {
    const page = await ctx.storage.list<string>("plans", { after });
    for (const { key, value } of page.items)
      if (Date.parse(value) - ctx.now() < SOON)
        await ctx.jobs.start("act", { subjectId: key });
    after = page.next;
  } while (after);
};
export default handler;
```

```ts
import type { JobHandler } from "../generated/handlers.js";

const handler: JobHandler<"jobs.act"> = async (ctx) => {
  for (;;) {
    // A person can move or cancel the plan while this waits.
    const plan = await ctx.storage.get<string>("plans", ctx.subjectId);
    if (!plan) return;
    const left = Date.parse(plan.value) - ctx.now();
    if (left <= 0) break;
    await ctx.sleep(Math.min(left, 30_000));
  }
  // Do the work here, in a way that a second run finds it done.
  await ctx.storage.put(
    "done",
    ctx.subjectId,
    new Date(ctx.now()).toISOString(),
  );
  await ctx.storage.delete("plans", ctx.subjectId);
};
export default handler;
```

The action that stores the plan also starts `act` when the time is near, because `watch` may look only after it.
