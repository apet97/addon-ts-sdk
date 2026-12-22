import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import type { ProjectionChangedHandler } from "../generated/handlers.js";
import { database, mapping } from "../lib/retainers.js";

/** Keep the client of the entry's project, so that a client retainer counts a new project at once. */
const handler: ProjectionChangedHandler<
  "projections.time_entries.changed"
> = async (ctx) => {
  const { projectId, project } = ctx.payload;
  if (!projectId || !project) return;
  await database(ctx.db).run(
    project.clientId
      ? mapping(ctx.workspaceId, projectId, project.clientId)
      : sql(
          "DELETE FROM project_clients WHERE workspace_id = ? AND project_id = ?",
          [ctx.workspaceId, projectId],
        ),
  );
};
export default handler;
