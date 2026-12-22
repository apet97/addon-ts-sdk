import {
  addressProblem,
  type DeliveryMessage,
  type DeliveryResult,
} from "@apet97/clockify-addon-sdk/define";
import type { SendState, Unsent } from "./store.js";

/** The header with the report ID. It is the same in each send of a report, so a receiver can drop a repeat. */
export const ID_HEADER = "x-weekly-report-id";
/** The header with `t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">`, made with the signing secret. */
export const SIGNATURE_HEADER = "x-weekly-report-signature";
/** The name of the signing secret in `ctx.secrets`. */
export const SIGNING_SECRET = "signing";
/** One local origin that may receive reports over http, for tests and local runs. Never set it in production. */
export const LOCAL_ORIGIN_VARIABLE = "WEEKLY_REPORT_LOCAL_ORIGIN";
/** The most sends of one report to one URL. */
export const MAX_SENDS = 3;

/** Why the add-on may not send to this URL. Only https URLs on public hosts receive reports. */
export const destinationProblem = (url: string) =>
  addressProblem(url, process.env[LOCAL_ORIGIN_VARIABLE]);

/** One report as a message signed with the secret. */
export function reportMessage(
  url: string,
  secret: string,
  report: Unsent,
): DeliveryMessage {
  return {
    id: report.reportId,
    url,
    headers: { [ID_HEADER]: report.reportId },
    sign: { header: SIGNATURE_HEADER, secret },
    maxSends: MAX_SENDS,
    localOrigin: process.env[LOCAL_ORIGIN_VARIABLE],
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
