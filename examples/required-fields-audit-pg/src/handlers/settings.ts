import { userNames } from "@apet97/clockify-addon-sdk/define";
import { sql, sqlInt, sqlText } from "@apet97/clockify-addon-sdk/stores/sql";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import { requiredEntryFields } from "@apet97/clockify115-sdk/timer";
import type { ComponentHandler } from "../generated/handlers.js";
import { page } from "../generated/pages.js";
import { database, lacksAny } from "../lib/entries.js";

const handler: ComponentHandler<"settings"> = async (ctx) => {
  const [{ workspaceSettings }, names, backfill] = await Promise.all([
    ctx.clockify.workspaces.get(),
    userNames(ctx.clockify),
    ctx.storage.get<{ at: number }>("backfill", "finished"),
  ]);
  const required = requiredEntryFields(workspaceSettings);
  const rows = await database(ctx.db).run(
    sql(
      `SELECT user_id, CAST(COUNT(*) AS INTEGER) AS missing FROM audited_entries WHERE workspace_id = ? AND ${lacksAny(required)} GROUP BY user_id`,
      [ctx.workspaceId],
    ),
  );
  const counts = rows
    .map((row) => {
      const userId = sqlText(row.user_id, "user_id");
      return {
        name: names.get(userId) ?? "Someone who left the workspace",
        missing: sqlInt(row.missing, "missing"),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  const total = counts.reduce((sum, { missing }) => sum + missing, 0);
  return defineComponent({
    ...page("settings"),
    body: [
      "Run backfill to check the last 30 days of entries for every user. Webhooks keep the result current. Run it again after the workspace requires another field, or after a project, task or tag is deleted: Clockify sends no webhook for the entries that used it.",
      backfill
        ? `The last backfill finished at ${new Date(backfill.value.at).toISOString().slice(0, 16).replace("T", " ")} UTC.`
        : "No backfill has finished yet.",
      `${total} entries miss a required field.`,
      ...counts.map(({ name, missing }) => `${name}: ${missing}`),
    ],
  })(ctx);
};
export default handler;
