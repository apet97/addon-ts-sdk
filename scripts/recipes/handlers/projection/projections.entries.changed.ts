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
