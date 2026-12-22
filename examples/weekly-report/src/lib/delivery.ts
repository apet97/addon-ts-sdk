import { createHmac } from "node:crypto";
import {
  OutsideAddressError,
  type TypedOutsideService,
} from "@apet97/clockify-addon-sdk/define";
import type { SendState, Unsent } from "./store.js";

/** The header with the report ID. It is the same in each send of a report, so a receiver can drop a repeat. */
export const ID_HEADER = "x-weekly-report-id";
/** The header with `t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">`, made with the signing secret. */
export const SIGNATURE_HEADER = "x-weekly-report-signature";
/** The most sends of one report. After a send that can succeed later, the next hourly run sends again. */
export const MAX_SENDS = 3;
const TRANSIENT = new Set([408, 425, 429]);
const SERVER_ERROR = 500;

/**
 * Send a report signed with the secret, and give the state of its delivery. A 2xx answer delivers it. A 3xx or 4xx
 * answer ends the delivery, except 408, 425 and 429. After another problem, the delivery stays pending until the
 * last send that MAX_SENDS allows.
 */
export async function send(
  service: TypedOutsideService,
  url: string,
  secret: string,
  report: Unsent,
): Promise<SendState> {
  const again = (problem: string): SendState =>
    report.sends + 1 < MAX_SENDS
      ? { delivery: "pending", problem }
      : {
          delivery: "failed",
          problem: `${problem} The add-on stopped after ${MAX_SENDS} sends.`,
        };
  const body = JSON.stringify({ reportId: report.reportId, ...report.summary });
  // raw-clock: the receiver compares the signature's time with the real clock
  const timestamp = Math.floor(Date.now() / 1000);
  const mac = createHmac("sha256", secret)
    .update(`${timestamp}.${body}`)
    .digest("hex");
  let answer: Response;
  try {
    answer = await service.fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [ID_HEADER]: report.reportId,
        [SIGNATURE_HEADER]: `t=${timestamp},v1=${mac}`,
      },
      body,
    });
  } catch (error) {
    if (error instanceof OutsideAddressError)
      return { delivery: "failed", problem: error.message };
    return again("The receiver did not answer.");
  }
  await answer.body?.cancel();
  if (answer.ok) return { delivery: "delivered" };
  const problem = `The receiver answered HTTP ${answer.status}.`;
  return answer.status >= SERVER_ERROR || TRANSIENT.has(answer.status)
    ? again(problem)
    : { delivery: "failed", problem };
}
