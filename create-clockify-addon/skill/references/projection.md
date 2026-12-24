# Keep a copy of time entries

Use a projection when the add-on needs many entries often: a total on each page view, a pace, an alert after a change. Do not write webhooks, a table and a reconcile job for that by hand. Late, repeated and lost webhooks, deletes and running timers each break such code in its own way, and the SDK handles all of them. An add-on that reads a few entries now and then needs no copy: use `timeEntriesIn` (`local-time.md`).

Declare the copy in `projections`. Its name is also its table name. See the [projection fields](spec-parts.md#projection).

```json
{
  "projections": {
    "entries": {
      "source": "timeEntries",
      "fields": ["projectId"],
      "running": false,
      "since": {
        "days": 62
      },
      "changed": {
        "uses": ["projects.get"]
      }
    }
  },
  "views": {
    "hours": {
      "path": "/api/hours"
    }
  },
  "migrations": [
    {
      "version": 1,
      "statements": [
        "CREATE TABLE projects (workspace_id TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, PRIMARY KEY (workspace_id, id))"
      ]
    }
  ]
}
```

The SDK adds the table, one webhook for each of `NEW_TIME_ENTRY`, `NEW_TIMER_STARTED`, `TIMER_STOPPED`, `TIME_ENTRY_UPDATED`, `TIME_ENTRY_DELETED`, and the hourly job `projection.<name>`, which reads every user's entries and corrects the table. It also adds the scopes of its own calls, `timeEntries.get`, `users.list`, `timeEntries.listForUser`. Do not list them in `uses` unless your handler calls them too. A projection needs a SQL store: `sqlite` or `postgres` on Node, `d1` on Workers. It takes these events for itself, so a webhook of the add-on cannot subscribe to them: react in `changed`.

Read the copy in any handler with `projections.<name>.rows(ctx, { startedFrom, startedBefore, where })` from `../generated/projections.js`. It returns the workspace's rows by start, typed by `fields`, with `startedAt` and `endedAt` in epoch milliseconds, and never a deleted entry. It has the entries of deactivated people too. SQL of your own on the table must say `gone = 0`, because the SDK keeps a deleted entry as a marked row. Do not write to the table.

```ts
import { json } from "@apet97/clockify-addon-sdk/define";
import type { ViewHandler } from "../generated/handlers.js";
import { projections } from "../generated/projections.js";

const WEEK_MS = 7 * 86_400_000;

const handler: ViewHandler<"views.hours"> = async (ctx) => {
  const hours: Record<string, number> = {};
  const rows = await projections.entries.rows(ctx, {
    startedFrom: ctx.now() - WEEK_MS,
  });
  for (const { projectId, startedAt, endedAt } of rows) {
    if (!projectId || endedAt === null) continue;
    hours[projectId] =
      (hours[projectId] ?? 0) + (endedAt - startedAt) / 3_600_000;
  }
  return json(hours);
};
export default handler;
```

`changed` runs after each delivery, when the table is already right. `before` and `after` are the entry's rows, `undefined` when the table has none. It also runs for a repeated delivery, so make it safe to run twice. Do not skip the work because `before` equals `after`: when your code fails, Clockify sends the delivery again, and then the two are equal. A lost webhook has no `changed`: the hourly job corrects the table, then `reconciled` runs with the number of corrected rows. So a value that must be right in the end needs `reconciled` too, or is computed from the rows when it is read.

```ts
import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import type { ProjectionChangedHandler } from "../generated/handlers.js";

const handler: ProjectionChangedHandler<"projections.entries.changed"> = async (
  ctx,
  { after },
) => {
  if (!ctx.db) throw new Error("This add-on needs a SQL store.");
  const projectId = after?.projectId;
  if (!projectId) return;
  const known = await ctx.db.run(
    sql("SELECT id FROM projects WHERE workspace_id = ? AND id = ?", [
      ctx.workspaceId,
      projectId,
    ]),
  );
  if (known.length) return;
  const { name } = await ctx.clockify.projects.get({ projectId });
  await ctx.db.run(
    sql(
      "INSERT INTO projects (workspace_id, id, name) VALUES (?, ?, ?) ON CONFLICT (workspace_id, id) DO UPDATE SET name = excluded.name",
      [ctx.workspaceId, projectId, name],
    ),
  );
};
export default handler;
```

The copy is empty until the first run of the hourly job, which starts at the first check for due jobs after the installation. To fill it at once, start that job at the installation with `"installed": { "start": "projection.<name>" }`, or from an action with `start: "projection.<name>"`. When you change `fields` after release, change the projection's name too: the table is made once, and the job fills the new one. Drop the old table in a migration with `DROP TABLE IF EXISTS`. A new database never has the old table, so an earlier migration that names it, such as an index, fails there: remove that migration in the same release, and do not use its version again.

The project gets `tests/projections.test.ts`. It creates, changes, deletes and restores entries as people do, loses and repeats webhooks, fails requests, and checks that the table equals Clockify's entries. Add the rules for your own tables to its `invariants`. In the request workflow, `workflow/invariants.ts` can use the same steps and faults: `steps: [...timeEntrySteps, …]` and `faults: timeEntryFaults`, both from `@apet97/clockify-addon-sdk/testing`.
