import {
  OutsideAddressError,
  type TypedOutsideService,
} from "@apet97/clockify-addon-sdk/define";
import type { WriteOutcome } from "@apet97/clockify-addon-sdk/jobs";
import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";

const UNREACHED = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN"]);

/** One message to a receiver outside Clockify. */
export interface SignedPost {
  readonly url: string;
  readonly secret: string;
  /** The ID of what is sent. A receiver can drop a second copy by it. */
  readonly id: string;
  readonly idHeader: string;
  /** The header with `t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">`. */
  readonly signatureHeader: string;
  readonly content: unknown;
}

/**
 * Post signed JSON once. A 2xx answer delivers it. A refused connection or a 3xx or 4xx answer refuses it. A 5xx
 * answer or a lost connection may have delivered it, so do not send it again.
 */
export async function postSigned(
  service: TypedOutsideService,
  { url, secret, id, idHeader, signatureHeader, content }: SignedPost,
): Promise<WriteOutcome> {
  const body = JSON.stringify(content);
  // raw-clock: the receiver compares the signature's time with the real clock
  const timestamp = Math.floor(Date.now() / 1000);
  const mac = hmac(
    sha256,
    new TextEncoder().encode(secret),
    new TextEncoder().encode(`${timestamp}.${body}`),
  );
  let answer: Response;
  try {
    answer = await service.fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [idHeader]: id,
        [signatureHeader]: `t=${timestamp},v1=${bytesToHex(mac)}`,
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
  if (answer.ok) return { status: "created", targetId: id };
  return answer.status >= 500
    ? { status: "possibly-committed", cause: `HTTP ${answer.status}` }
    : { status: "refused", reason: `HTTP ${answer.status}` };
}
