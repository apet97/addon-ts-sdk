import type { JobHandler } from "../generated/handlers.js";
import { ensureTags, STANDARD } from "../lib/tags.js";

/** Each installation starts this job. */
const handler: JobHandler<"jobs.setup"> = async (ctx) => {
  await ensureTags(ctx.workspaceId, ctx.clockify, STANDARD);
};
export default handler;
