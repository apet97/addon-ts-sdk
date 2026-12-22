import { currentRecord, listAll } from "@apet97/clockify-addon-sdk/define";
import type { WebhookHandler } from "../generated/handlers.js";

/**
 * Read the project's tasks as they are now and create each missing one. A repeated or late delivery
 * finds the tasks and creates nothing. A failed create fails the delivery, which Clockify sends again.
 */
const handler: WebhookHandler<"webhooks.projects"> = async (ctx) => {
  const projectId = ctx.payload.id;
  if (!projectId) return;
  const wanted = new Set(
    ctx.settings.taskNames
      .split(",")
      .map((name) => name.trim())
      .filter(Boolean),
  );
  const tasks = await currentRecord(ctx, () =>
    listAll(ctx.clockify.tasks.list, { projectId }),
  );
  if (!tasks) return;
  for (const task of tasks) wanted.delete(task.name);
  for (const name of wanted)
    await ctx.clockify.tasks.create({ projectId, body: { name } });
};
export default handler;
