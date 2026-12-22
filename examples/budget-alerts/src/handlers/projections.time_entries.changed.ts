import type { ProjectionChangedHandler } from "../generated/handlers.js";
import {
  budgets,
  configOf,
  database,
  evaluate,
  noteLate,
  periodOf,
} from "../lib/budgets.js";
import { deliverAlerts } from "../lib/jobs.js";

/**
 * Evaluate the time budgets of the projects that the entry was on and is on, in the period that runs now. A period that
 * has ended waits for the next recompute, which evaluates it for time and money.
 */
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
    const starts = [before, after].flatMap((entry) =>
      entry?.projectId === projectId ? [entry.startedAt] : [],
    );
    for (const budget of await budgets(db, workspaceId, projectId)) {
      // Only a recompute, which reads the project again, gives a budget its first period and changes its zone.
      const { unit, timeZone, periodStart } = budget;
      if (timeZone === null || periodStart === null) continue;
      const period = periodOf(budget, timeZone, now);
      // The last period is among them when this change is the first of a new one.
      await noteLate(
        db,
        workspaceId,
        projectId,
        [periodStart, ...starts].filter((moment) => moment < period.start),
      );
      if (unit === "time")
        raised.push(
          ...(await evaluate(
            db,
            workspaceId,
            budget,
            { ...config, timeZone },
            [{ period }],
            now,
          )),
        );
    }
  }
  if (raised.some(({ pending }) => pending)) await deliverAlerts(ctx.jobs);
};
export default handler;
