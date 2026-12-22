import type {
  DeliveryMessage,
  HandlerContext,
} from "@apet97/clockify-addon-sdk/define";
import { sql, sqlText } from "@apet97/clockify-addon-sdk/stores/sql";
import { database, type Alert } from "./budgets.js";

/** The header with the alert ID. A receiver can drop a second copy by it. */
export const ID_HEADER = "x-budget-alerts-id";
/** The header with `t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">`. */
export const SIGNATURE_HEADER = "x-budget-alerts-signature";
/** The name of the signing secret in `ctx.secrets`. */
export const SIGNING_SECRET = "signing";
/** The shortest signing secret that the settings accept. */
export const MIN_SECRET_LENGTH = 32;

/**
 * The signing secret, or undefined while none is saved. Release 1 kept it as plain text in the table `config`: the first
 * call after the update moves it to `ctx.secrets` and empties the column.
 */
export async function signingSecret(
  ctx: Pick<HandlerContext, "db" | "secrets" | "workspaceId">,
): Promise<string | undefined> {
  const db = database(ctx.db);
  const [row] = await db.run(
    sql(
      "SELECT old_secret FROM config WHERE workspace_id = ? AND old_secret IS NOT NULL",
      [ctx.workspaceId],
    ),
  );
  const saved = await ctx.secrets.get(SIGNING_SECRET);
  if (!row) return saved;
  // Save before the column is emptied: a process that stops in between loses nothing, and the next call ends the move.
  const secret = saved ?? sqlText(row.old_secret, "old_secret");
  if (saved === undefined) await ctx.secrets.put(SIGNING_SECRET, secret);
  await db.run(
    sql("UPDATE config SET old_secret = NULL WHERE workspace_id = ?", [
      ctx.workspaceId,
    ]),
  );
  return secret;
}

/** One alert as a signed message, with time in seconds and money in minor units of `currency`. */
export function alertMessage(
  workspaceId: string,
  alert: Alert,
  destination: string,
  secret: string,
): DeliveryMessage {
  return {
    id: alert.id,
    to: destination,
    headers: { [ID_HEADER]: alert.id },
    sign: { header: SIGNATURE_HEADER, secret },
    body: {
      id: alert.id,
      workspaceId,
      project: { id: alert.projectId, name: alert.projectName },
      budget: alert.unit,
      threshold: alert.percent,
      used: alert.used,
      limit: alert.budget,
      currency: alert.currency,
      periodStart: new Date(alert.periodStart).toISOString(),
      periodEnd:
        alert.periodEnd === null
          ? null
          : new Date(alert.periodEnd).toISOString(),
      crossing: alert.crossing,
      raisedAt: new Date(alert.raisedAt).toISOString(),
    },
  };
}
