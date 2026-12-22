import type { TypedOutsideService } from "@apet97/clockify-addon-sdk/define";
import type { WriteOutcome } from "@apet97/clockify-addon-sdk/jobs";
import type { Alert } from "./budgets.js";
import { postSigned } from "./signed-post.js";

/** The header with the alert ID. A receiver can drop a second copy by it. */
export const ID_HEADER = "x-budget-alerts-id";
/** The header with `t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">`. */
export const SIGNATURE_HEADER = "x-budget-alerts-signature";
/** The shortest signing secret that the settings accept. */
export const MIN_SECRET_LENGTH = 32;

/**
 * Post one signed alert as JSON, with time in seconds and money in minor units of `currency`.
 */
export async function send(
  service: TypedOutsideService,
  workspaceId: string,
  alert: Alert,
  destination: string,
  secret: string,
): Promise<WriteOutcome> {
  return postSigned(service, {
    url: destination,
    secret,
    id: alert.id,
    idHeader: ID_HEADER,
    signatureHeader: SIGNATURE_HEADER,
    content: {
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
  });
}
