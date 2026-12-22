import { sql, sqlInt, sqlText } from "@apet97/clockify-addon-sdk/stores/sql";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import { requiredEntryFields } from "@apet97/clockify115-sdk/timer";
import type { ComponentHandler } from "../generated/handlers.js";
import { page } from "../generated/pages.js";
import { database, lacksAny } from "../lib/entries.js";

const handler: ComponentHandler<"settings"> = async (ctx) => {
  const { workspaceSettings } = await ctx.clockify.workspaces.get();
  const required = requiredEntryFields(workspaceSettings);
  const rows = await database(ctx.db).run(
    sql(
      `SELECT user_id, CAST(COUNT(*) AS INTEGER) AS missing FROM audited_entries WHERE workspace_id = ? AND ${lacksAny(required)} GROUP BY user_id ORDER BY user_id`,
      [ctx.workspaceId],
    ),
  );
  const counts = rows.map((row) => ({
    userId: sqlText(row.user_id, "user_id"),
    missing: sqlInt(row.missing, "missing"),
  }));
  const total = counts.reduce((sum, { missing }) => sum + missing, 0);
  return defineComponent({
    ...page("settings"),
    body: [
      "Run backfill to check the last 30 days of entries for every user. Webhooks keep the result current. Run it again after the workspace requires another field.",
      `${total} entries miss a required field.`,
      ...counts.map(({ userId, missing }) => `User ${userId}: ${missing}`),
    ],
  })(ctx);
};
export default handler;
