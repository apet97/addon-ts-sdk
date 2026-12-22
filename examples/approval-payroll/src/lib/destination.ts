import type { DeliveryMessage } from "@apet97/clockify-addon-sdk/define";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { bounds, type Period } from "./periods.js";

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

/**
 * The batch as a message. After a lost answer the add-on asks GET <destination>/<batch ID>: 200 means that the payroll
 * system has the batch, and 404 that it never accepted it and will not accept it later.
 */
export function exportMessage(
  destination: string,
  body: ReturnType<typeof batch>,
  attempt: number,
): DeliveryMessage {
  return {
    id: body.batchId,
    to: destination,
    body,
    readBack: `${destination.replace(/\/$/, "")}/${body.batchId}`,
    attempt,
  };
}
