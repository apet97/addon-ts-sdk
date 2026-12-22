import { classifyClockifyError } from "@apet97/clockify115-sdk/errors";
import type { ProjectionChangedHandler } from "../generated/handlers.js";
import { database, linkClient } from "../lib/retainers.js";

type Handler = ProjectionChangedHandler<"projections.time_entries.changed">;

/** The project, or undefined when Clockify refuses the read. A rate limit or a failure of Clockify throws. */
async function read(ctx: Parameters<Handler>[0], projectId: string) {
  try {
    return await ctx.clockify.projects.get({ projectId });
  } catch (error) {
    if (classifyClockifyError(error)?.retryable === false) return;
    throw error;
  }
}

/**
 * Store the client of the entry's project, so that a client retainer counts a new project at once. The project is
 * always read: the payload can be older than the stored client.
 */
const handler: Handler = async (ctx, { after }) => {
  if (!after?.projectId) return;
  const readAt = ctx.now();
  const project = await read(ctx, after.projectId);
  if (!project) return;
  await database(ctx.db).run(
    linkClient(ctx.workspaceId, after.projectId, project.clientId, readAt),
  );
};
export default handler;
