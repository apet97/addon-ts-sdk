import {
  billableAmount,
  HttpError,
  listAll,
  round,
  workspaceCurrency,
} from "@apet97/clockify-addon-sdk/define";
import type { ViewHandler } from "../generated/handlers.js";

const handler: ViewHandler<"components.budget.views.budget"> = async (ctx) => {
  const { projectId, budget } = ctx.query;
  if (!(budget > 0)) throw new HttpError(400, "budget must be above 0.");
  // A project that does not exist answers 404 by itself.
  await ctx.clockify.projects.get({ projectId });
  const users = await listAll(ctx.clockify.users.list, {
    status: "ALL",
    "include-roles": false,
  });
  let spent = 0;
  for (const user of users)
    // Every entry of the project, of all dates: the request sends no time window.
    for (const entry of await listAll(ctx.clockify.timeEntries.listForUser, {
      userId: user.id,
      project: projectId,
    }))
      spent += billableAmount(entry);
  return {
    currency: await workspaceCurrency(ctx.clockify),
    spent: round(spent),
    remaining: round(Math.max(0, budget - spent)),
    percentUsed: round((spent / budget) * 100, 1),
    overBudget: round(spent) > budget,
  };
};
export default handler;
