import type { WriteOutcome } from "@apet97/clockify-addon-sdk/jobs";
import { boundedFetch } from "@apet97/clockify115-sdk/bounded-fetch";
import { validateWebhookUrl } from "@apet97/clockify115-sdk/webhooks";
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
/** One local origin that may receive alerts over http, for tests and local runs. Never set it in production. */
export const LOCAL_ORIGIN_VARIABLE = "BUDGET_ALERTS_LOCAL_ORIGIN";
const DEADLINE_MS = 10_000;
const MAX_ANSWER_BYTES = 64 * 1024;
const UNREACHED = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN"]);
const post = boundedFetch({
  deadlineMs: DEADLINE_MS,
  maxResponseBytes: MAX_ANSWER_BYTES,
});

/** Why the add-on may not post to this address: only https addresses on public hosts receive alerts. */
export function destinationProblem(address: string): string | undefined {
  const local = process.env[LOCAL_ORIGIN_VARIABLE];
  if (local && URL.parse(address)?.origin === local) return undefined;
  const checked = validateWebhookUrl(address);
  return checked.ok ? undefined : checked.reason;
}

/** The JSON body of an alert. Time is in seconds; money is in minor units of `currency`. */
export function payloadOf(workspaceId: string, alert: Alert) {
  return {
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
  };
}

/** The signature header value for a body sent at `timestamp` seconds. */
export function signature(secret: string, timestamp: number, body: string) {
  const mac = hmac(
    sha256,
    new TextEncoder().encode(secret),
    new TextEncoder().encode(`${timestamp}.${body}`),
  );
  return `t=${timestamp},v1=${bytesToHex(mac)}`;
}

function unreached(error: unknown) {
  const cause: unknown = error instanceof Error ? error.cause : undefined;
  return (
    cause instanceof Error &&
    "code" in cause &&
    typeof cause.code === "string" &&
    UNREACHED.has(cause.code)
  );
}

/**
 * Post one signed alert. A 2xx answer delivers it. A refused connection or a 3xx or 4xx answer refuses it. A
 * 5xx answer or a lost connection may have delivered it, so it is not sent again.
 */
export async function send(
  workspaceId: string,
  alert: Alert,
  destination: string,
  secret: string,
): Promise<WriteOutcome> {
  const problem = destinationProblem(destination);
  if (problem) return { status: "refused", reason: problem };
  const body = JSON.stringify(payloadOf(workspaceId, alert));
  let answer: Response;
  try {
    answer = await post(destination, {
      method: "POST",
      redirect: "manual",
      headers: {
        "content-type": "application/json",
        [ID_HEADER]: alert.id,
        [SIGNATURE_HEADER]: signature(
          secret,
          Math.floor(Date.now() / 1000),
          body,
        ),
      },
      body,
    });
  } catch (error) {
    return unreached(error)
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
