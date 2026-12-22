import type { ProjectionChangedHandler } from "../generated/handlers.js";
import {
  budgets,
  configOf,
  database,
  evaluate,
  periodOf,
} from "../lib/budgets.js";
import { deliverAlerts } from "../lib/jobs.js";

/** Evaluate the time budgets of the projects that the entry was on and is on. */
const handler: ProjectionChangedHandler<
  "projections.time_entries.changed"
> = async (ctx, { before, after }) => {
  const { workspaceId } = ctx;
  const db = database(ctx.db);
  const now = ctx.now();
  const config = await configOf(db, workspaceId);
  const raised = [];
  for (const projectId of new Set([before?.projectId, after?.projectId])) {
    if (!projectId) continue;
    for (const budget of await budgets(db, workspaceId, projectId)) {
      // Only a recompute, which reads the project again, changes the zone of a budget.
      const { unit, timeZone } = budget;
      if (unit === "time" && timeZone !== null)
        raised.push(
          ...(await evaluate(
            db,
            workspaceId,
            budget,
            { ...config, timeZone },
            periodOf(budget, timeZone, now),
            now,
          )),
        );
    }
  }
  if (raised.some(({ pending }) => pending)) await deliverAlerts(ctx.jobs);
};
export default handler;
