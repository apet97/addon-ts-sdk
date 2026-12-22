import {
  OutsideAddressError,
  type TypedOutsideService,
} from "@apet97/clockify-addon-sdk/define";
import type { WriteOutcome } from "@apet97/clockify-addon-sdk/jobs";
import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import type { Alert } from "./budgets.js";

/** The header with the alert ID. A receiver can drop a second copy by it. */
export const ID_HEADER = "x-budget-alerts-id";
/** The header with `t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">`. */
export const SIGNATURE_HEADER = "x-budget-alerts-signature";
/** The shortest signing secret that the settings accept. */
export const MIN_SECRET_LENGTH = 32;
const UNREACHED = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN"]);

/**
 * Post one signed alert as JSON, with time in seconds and money in minor units of `currency`. A 2xx answer delivers
 * it. A refused connection or a 3xx or 4xx answer refuses it. A 5xx answer or a lost connection may have delivered
 * it, so it is not sent again.
 */
export async function send(
  service: TypedOutsideService,
  workspaceId: string,
  alert: Alert,
  destination: string,
  secret: string,
): Promise<WriteOutcome> {
  const body = JSON.stringify({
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
  });
  // raw-clock: the receiver compares the signature's time with the real clock
  const timestamp = Math.floor(Date.now() / 1000);
  const mac = hmac(
    sha256,
    new TextEncoder().encode(secret),
    new TextEncoder().encode(`${timestamp}.${body}`),
  );
  let answer: Response;
  try {
    answer = await service.fetch(destination, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [ID_HEADER]: alert.id,
        [SIGNATURE_HEADER]: `t=${timestamp},v1=${bytesToHex(mac)}`,
      },
      body,
    });
  } catch (error) {
    if (error instanceof OutsideAddressError)
      return { status: "refused", reason: error.message };
    const cause: unknown = error instanceof Error ? error.cause : undefined;
    return cause instanceof Error &&
      "code" in cause &&
      typeof cause.code === "string" &&
      UNREACHED.has(cause.code)
      ? {
          status: "refused",
          reason: "The address did not accept a connection.",
        }
      : {
          status: "possibly-committed",
          cause: "The connection ended without an answer.",
        };
  }
  await answer.body?.cancel();
  if (answer.ok) return { status: "created", targetId: alert.id };
  return answer.status >= 500
    ? { status: "possibly-committed", cause: `HTTP ${answer.status}` }
    : { status: "refused", reason: `HTTP ${answer.status}` };
}
