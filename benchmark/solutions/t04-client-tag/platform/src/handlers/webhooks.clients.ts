import { listAll } from "@apet97/clockify-addon-sdk/define";
import { classifyClockifyError } from "@apet97/clockify115-sdk/errors";
import type { WebhookHandler } from "../generated/handlers.js";

/**
 * Read the client as it is now and create its tag when no tag has that name. A repeated or late
 * delivery finds the tag and creates nothing. A failed create fails the delivery, which Clockify sends again.
 */
const handler: WebhookHandler<"webhooks.clients"> = async (ctx) => {
  const clientId = ctx.payload.id;
  if (!clientId) return;
  let client;
  try {
    client = await ctx.clockify.clients.get({ clientId });
  } catch (error) {
    // The record was deleted before this delivery arrived.
    if (classifyClockifyError(error)?.code === "not_found") return;
    throw error;
  }
  const name = `client: ${client.name}`;
  const tags = await listAll(ctx.clockify.tags.list, {
    name,
    "strict-name-search": true,
  });
  if (tags.some((tag) => tag.name === name)) return;
  await ctx.clockify.tags.create({ body: { name } });
};
export default handler;
