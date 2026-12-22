import type {
  DeliveryMessage,
  DeliveryResult,
} from "@apet97/clockify-addon-sdk/define";
import type { SendState, Unsent } from "./store.js";

/** The header with the report ID. It is the same in each send of a report, so a receiver can drop a repeat. */
export const ID_HEADER = "x-weekly-report-id";
/** The header with `t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">`, made with the signing secret. */
export const SIGNATURE_HEADER = "x-weekly-report-signature";
/** The name of the signing secret in `ctx.secrets`. */
export const SIGNING_SECRET = "signing";
/** The most sends of one report to one URL. */
export const MAX_SENDS = 3;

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
