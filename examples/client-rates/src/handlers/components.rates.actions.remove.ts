import { HttpError } from "@apet97/clockify-addon-sdk/define";
import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import type { ActionHandler } from "../generated/handlers.js";
import { EVERYBODY } from "../lib/rules.js";
import { startRun } from "../lib/start.js";
import { database } from "../lib/store.js";

const handler: ActionHandler<"components.rates.actions.remove"> = async (
  ctx,
) => {
  const { client, person } = ctx.body;
  const db = database(ctx.db);
  const removed = await db.run(
    sql(
      "DELETE FROM client_rates WHERE workspace_id = ? AND client_id = ? AND user_id = ? RETURNING client_id",
      [ctx.workspaceId, client, person === "everybody" ? EVERYBODY : person],
    ),
  );
  if (!removed.length) throw new HttpError(404, "This rate is gone already.");
  return {
    message: `Removed. ${await startRun(db, ctx.workspaceId, ctx.jobs)}`,
  };
};
export default handler;
