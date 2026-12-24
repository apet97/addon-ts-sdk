import { HttpError } from "@apet97/clockify-addon-sdk/define";
import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import type { ActionHandler } from "../generated/handlers.js";
import { startRun } from "../lib/start.js";
import { choiceOf, database, handMade } from "../lib/store.js";

/** Allow the client's rate in place of one listed rate, or of all. The run writes it only while both amounts still hold. */
const handler: ActionHandler<"components.rates.actions.use"> = async (ctx) => {
  const db = database(ctx.db);
  const listed = await handMade(db, ctx.workspaceId);
  const { choice } = ctx.body;
  let chosen = (await choiceOf(listed)) === choice ? listed : [];
  for (const row of listed)
    if (!chosen.length && (await choiceOf([row])) === choice) chosen = [row];
  if (!chosen.length)
    throw new HttpError(
      409,
      "The rates have changed since this page was drawn. Refresh the page and look again.",
    );
  await db.atomic(
    chosen.map((row) =>
      sql(
        "UPDATE fields SET allowed = ? WHERE workspace_id = ? AND project_id = ? AND user_id = ? AND owner <> 'addon' AND amount = ?",
        [
          row.permission,
          ctx.workspaceId,
          row.projectId,
          row.userId,
          row.amount,
        ],
      ),
    ),
  );
  const own = chosen.some(({ userId, shared }) => userId && !shared);
  return {
    message: `The client's rate replaces ${chosen.length === 1 ? "this rate" : `these ${chosen.length} rates`}. ${await startRun(db, ctx.workspaceId, ctx.jobs)}${own ? " For a person who left, it waits until they are active again." : ""}`,
  };
};
export default handler;
