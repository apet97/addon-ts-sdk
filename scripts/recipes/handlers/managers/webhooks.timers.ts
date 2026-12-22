import {
  deliveredEntry,
  projectManagers,
  teamManagers,
} from "@apet97/clockify-addon-sdk/define";
import type { WebhookHandler } from "../generated/handlers.js";

const handler: WebhookHandler<"webhooks.timers"> = async (ctx) => {
  const entry = await deliveredEntry(ctx.clockify, ctx);
  if (!entry) return;
  // Both read the people once. Then ask managersOf for as many projects or people as you like.
  const managersOf = entry.projectId
    ? await projectManagers(ctx.clockify)
    : await teamManagers(ctx.clockify);
  const { people, standIn } = await managersOf(
    entry.projectId ?? ctx.payload.userId,
  );
  // Send the message to each person here. A project can have several managers.
  await ctx.storage.put("told", ctx.payload.id, {
    people: people.map(({ id }) => id),
    // The owner and the admins got it, because nobody manages this project or person. Say so in the message.
    standIn,
  });
};
export default handler;
