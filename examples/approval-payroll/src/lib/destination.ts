import {
  OutsideAddressError,
  type TypedOutsideService,
} from "@apet97/clockify-addon-sdk/define";
import type {
  ReadbackOutcome,
  WriteOutcome,
} from "@apet97/clockify-addon-sdk/jobs";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { bounds, type Period } from "./periods.js";

/** The header with the batch ID. The payroll system can drop a second copy by it. */
const KEY_HEADER = "idempotency-key";
const UNREACHED = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN"]);

/** The same ID for every attempt to export one period of one workspace. */
export function batchId(workspaceId: string, start: string): string {
  return bytesToHex(
    sha256(new TextEncoder().encode(`${workspaceId}/${start}`)),
  ).slice(0, 32);
}

/** The batch for a confirmed period: the lines that a manager approved and payroll confirmed. */
export function batch(workspaceId: string, period: Period) {
  const { to } = bounds(period.start);
  return {
    batchId: batchId(workspaceId, period.start),
    workspaceId,
    period: {
      start: period.start,
      end: new Date(to - 1).toISOString().slice(0, 10),
    },
    digest: period.digest,
    approvedBy: period.approval?.by,
    confirmedBy: period.confirmation?.by,
    lines: period.lines.map(({ userId, name, seconds }) => ({
      userId,
      name,
      seconds,
    })),
  };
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
 * POST the batch as JSON. 2xx exports it. A refused connection or a 3xx or 4xx answer refuses it. A 5xx answer
 * or a lost connection may have exported it, so the job reads it back before anything else.
 */
export async function send(
  service: TypedOutsideService,
  destination: string,
  body: ReturnType<typeof batch>,
): Promise<WriteOutcome> {
  let answer: Response;
  try {
    answer = await service.fetch(destination, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [KEY_HEADER]: body.batchId,
      },
      body: JSON.stringify(body),
    });
  } catch (error) {
    if (error instanceof OutsideAddressError)
      return { status: "refused", reason: error.message };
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
  if (answer.ok) return { status: "created", targetId: body.batchId };
  return answer.status >= 500
    ? { status: "possibly-committed", cause: `HTTP ${answer.status}` }
    : { status: "refused", reason: `HTTP ${answer.status}` };
}

/**
 * Ask the payroll system for a batch: GET <destination>/<batch ID>. 200 means it has the batch. 404 means it
 * never accepted it, which the payroll system must answer only for a batch it will not accept later.
 */
export async function readBack(
  service: TypedOutsideService,
  destination: string,
  id: string,
): Promise<ReadbackOutcome> {
  try {
    const answer = await service.fetch(
      `${destination.replace(/\/$/, "")}/${id}`,
      {
        method: "GET",
      },
    );
    await answer.body?.cancel();
    if (answer.status === 200) return { status: "found", value: { id } };
    if (answer.status === 404) return { status: "absent", confirmed: true };
    return { status: "unreadable", reason: `HTTP ${answer.status}` };
  } catch (error) {
    return {
      status: "unreadable",
      reason:
        error instanceof OutsideAddressError ? error.message : "No answer.",
    };
  }
}
