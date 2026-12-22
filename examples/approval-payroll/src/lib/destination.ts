import {
  addressProblem,
  type DeliveryMessage,
} from "@apet97/clockify-addon-sdk/define";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { bounds, type Period } from "./periods.js";

/** One local origin that may receive exports over http, for tests and local runs. Never set it in production. */
export const LOCAL_ORIGIN_VARIABLE = "APPROVAL_PAYROLL_LOCAL_ORIGIN";

/** Why the add-on may not export to this address: only https addresses on public hosts receive exports. */
export const destinationProblem = (address: string) =>
  addressProblem(address, process.env[LOCAL_ORIGIN_VARIABLE]);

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
    url: destination,
    body,
    readBack: `${destination.replace(/\/$/, "")}/${body.batchId}`,
    attempt,
    localOrigin: process.env[LOCAL_ORIGIN_VARIABLE],
  };
}
