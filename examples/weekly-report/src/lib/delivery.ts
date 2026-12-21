import { createHmac } from "node:crypto";
import { boundedFetch } from "@apet97/clockify115-sdk/bounded-fetch";
import { validateWebhookUrl } from "@apet97/clockify115-sdk/webhooks";
import type { SendState, Unsent } from "./store.js";

/** The header with the report ID. It is the same in each send of a report, so a receiver can drop a repeat. */
export const ID_HEADER = "x-weekly-report-id";
/** The header with `t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">`, made with the signing secret. */
export const SIGNATURE_HEADER = "x-weekly-report-signature";
/** One local origin that may receive reports over http, for tests and local runs. Never set it in production. */
export const LOCAL_ORIGIN_VARIABLE = "WEEKLY_REPORT_LOCAL_ORIGIN";
/** The most sends of one report. After a send that can succeed later, the next hourly run sends again. */
export const MAX_SENDS = 3;
const DEADLINE_MS = 10_000;
const MAX_ANSWER_BYTES = 64 * 1024;
const TRANSIENT = new Set([408, 425, 429]);
const SERVER_ERROR = 500;

const post = boundedFetch({
  deadlineMs: DEADLINE_MS,
  maxResponseBytes: MAX_ANSWER_BYTES,
});

/** Why the add-on may not send to this URL. Only https URLs on public hosts receive reports. */
export function destinationProblem(url: string): string | undefined {
  const local = process.env[LOCAL_ORIGIN_VARIABLE];
  if (local && URL.parse(url)?.origin === local) return undefined;
  const checked = validateWebhookUrl(url);
  return checked.ok ? undefined : checked.reason;
}

/**
 * Send a report signed with the secret, and give the state of its delivery. A 2xx answer delivers it. A 3xx or 4xx
 * answer ends the delivery, except 408, 425 and 429. After another problem, the delivery stays pending until the
 * last send that MAX_SENDS allows.
 */
export async function send(
  url: string,
  secret: string,
  report: Unsent,
): Promise<SendState> {
  const unsafe = destinationProblem(url);
  if (unsafe)
    return {
      delivery: "failed",
      problem: `The add-on does not send to this URL: ${unsafe}.`,
    };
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
    answer = await post(url, {
      method: "POST",
      redirect: "manual",
      headers: {
        "content-type": "application/json",
        [ID_HEADER]: report.reportId,
        [SIGNATURE_HEADER]: `t=${timestamp},v1=${mac}`,
      },
      body,
    });
  } catch {
    return again("The receiver did not answer.");
  }
  await answer.body?.cancel();
  if (answer.ok) return { delivery: "delivered" };
  const problem = `The receiver answered HTTP ${answer.status}.`;
  return answer.status >= SERVER_ERROR || TRANSIENT.has(answer.status)
    ? again(problem)
    : { delivery: "failed", problem };
}
