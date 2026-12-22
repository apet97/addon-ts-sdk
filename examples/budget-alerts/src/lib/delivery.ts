import type { DeliveryMessage } from "@apet97/clockify-addon-sdk/define";
import type { Alert } from "./budgets.js";

/** The header with the alert ID. A receiver can drop a second copy by it. */
export const ID_HEADER = "x-budget-alerts-id";
/** The header with `t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">`. */
export const SIGNATURE_HEADER = "x-budget-alerts-signature";
/** The name of the signing secret in `ctx.secrets`. */
export const SIGNING_SECRET = "signing";
/** The shortest signing secret that the settings accept. */
export const MIN_SECRET_LENGTH = 32;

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
      crossing: alert.crossing,
      raisedAt: new Date(alert.raisedAt).toISOString(),
    },
  };
}
