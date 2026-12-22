import { sql, sqlInt, sqlText } from "@apet97/clockify-addon-sdk/stores/sql";
import type { ViewHandler } from "../generated/handlers.js";
import { database } from "../lib/entries.js";

const handler: ViewHandler<"components.board.views.teamHours"> = async (
  ctx,
) => {
  const rows = await database(ctx.db).run(
    sql(
      "SELECT user_id, COUNT(*) AS entries, SUM(seconds) AS seconds FROM entries WHERE workspace_id = ? GROUP BY user_id ORDER BY user_id",
      [ctx.workspaceId],
    ),
  );
  return {
    people: rows.map((row) => ({
      userId: sqlText(row.user_id, "user_id"),
      entries: sqlInt(row.entries, "entries"),
      seconds: sqlInt(row.seconds, "seconds"),
    })),
  };
};
export default handler;
