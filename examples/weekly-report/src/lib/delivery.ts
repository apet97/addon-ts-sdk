import type {
  DeliveryMessage,
  DeliveryResult,
  HandlerContext,
} from "@apet97/clockify-addon-sdk/define";
import { sql, sqlText } from "@apet97/clockify-addon-sdk/stores/sql";
import { database, type SendState, type Unsent } from "./store.js";

/** The header with the report ID. It is the same in each send of a report, so a receiver can drop a repeat. */
export const ID_HEADER = "x-weekly-report-id";
/** The header with `t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">`, made with the signing secret. */
export const SIGNATURE_HEADER = "x-weekly-report-signature";
/** The name of the signing secret in `ctx.secrets`. */
export const SIGNING_SECRET = "signing";
/** The most sends of one report to one URL. */
export const MAX_SENDS = 3;

/**
 * The signing secret, or undefined before the first save. Release 1 kept it as plain text in the table
 * `report_settings`: the first call after the update moves it to `ctx.secrets` and empties the column.
 */
export async function signingSecret(
  ctx: Pick<HandlerContext, "db" | "secrets" | "workspaceId" | "addonId">,
): Promise<string | undefined> {
  const db = database(ctx.db);
  const ids = [ctx.workspaceId, ctx.addonId];
  const [row] = await db.run(
    sql(
      "SELECT old_secret FROM report_settings WHERE workspace_id = ? AND addon_id = ? AND old_secret IS NOT NULL",
      ids,
    ),
  );
  const saved = await ctx.secrets.get(SIGNING_SECRET);
  if (!row) return saved;
  // Save before the column is emptied: a process that stops in between loses nothing, and the next call ends the move.
  const secret = saved ?? sqlText(row.old_secret, "old_secret");
  if (saved === undefined) await ctx.secrets.put(SIGNING_SECRET, secret);
  await db.run(
    sql(
      "UPDATE report_settings SET old_secret = NULL WHERE workspace_id = ? AND addon_id = ?",
      ids,
    ),
  );
  return secret;
}

/** One report as a message signed with the secret. */
export function reportMessage(
  url: string,
  secret: string,
  report: Unsent,
): DeliveryMessage {
  return {
    id: report.reportId,
    to: url,
    headers: { [ID_HEADER]: report.reportId },
    sign: { header: SIGNATURE_HEADER, secret },
    maxSends: MAX_SENDS,
    body: { reportId: report.reportId, ...report.summary },
  };
}

/** The state to record for a report after `ctx.deliver`. */
export function sendState(result: DeliveryResult): SendState {
  switch (result.status) {
    case "delivered":
      return { delivery: "delivered", sends: result.sends };
    case "waiting":
      return result.until === null
        ? { delivery: "blocked", problem: result.reason, sends: result.sends }
        : {
            delivery: "pending",
            problem: result.reason,
            sends: result.sends,
            sendAt: result.until,
          };
    case "refused":
    case "unknown":
      return {
        delivery: "failed",
        problem: result.reason,
        sends: result.sends,
      };
  }
}
