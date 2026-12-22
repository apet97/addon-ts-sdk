import type { ProcessedRow } from "./ledger";
import { assertNever } from "../shared/assert-never";

export type WriteOutcome<T = unknown> =
  | { readonly status: "created"; readonly value: T }
  | { readonly status: "created"; readonly targetId: string }
  | {
      readonly status: "refused";
      readonly reason: string | { readonly kind: string };
      /** The error that the Clockify SDK's `runWrite` gives. A `JobFenceError` in it counts as thrown. */
      readonly error?: unknown;
    }
  | { readonly status: "possibly-committed"; readonly cause: string };

export type ReadbackOutcome<T = unknown> =
  | { readonly status: "found"; readonly value: T }
  | { readonly status: "absent"; readonly confirmed?: boolean }
  | { readonly status: "unreadable"; readonly reason: string };

type Awaitable<T> = T | Promise<T>;

export interface ProcessRow<T = unknown> {
  readonly rowKey: string;
  readonly marker: string;
  /**
   * Send the row's one write. It runs right after the claim that checks ownership and marks the row sent,
   * in one statement. Pass `signal` to the request: it aborts when this run's lease ends, after which
   * another worker may take the job over and read the row back. When the job's fence stopped the
   * write before it left the add-on (`JobFenceError.notSent`), the next run sends the row.
   */
  readonly send: (
    marker: string,
    options: { readonly signal: AbortSignal },
  ) => Awaitable<WriteOutcome<T>>;
  /** Minimum age of the persisted attempt before read-back. An earlier call returns the uncertain row. */
  readonly settlementMs?: number;
  /** Set confirmed on an absent result only after settlement and a complete follow-up search. */
  readonly readBack?: (
    marker: string,
    row: Extract<ProcessedRow, { status: "possibly-committed" }>,
  ) => Awaitable<ReadbackOutcome<T> | WriteOutcome<T>>;
  readonly extractId?: (value: T) => string | null | undefined;
}

export type RowResult =
  | { readonly status: "created"; readonly targetId: string }
  | { readonly status: "refused"; readonly reason: string }
  | { readonly status: "possibly-committed"; readonly reason: string };

function entityId(value: unknown) {
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && "id" in value) return value.id;
  return undefined;
}

export function rowResult<T>(
  answer: WriteOutcome<T> | ReadbackOutcome<T>,
  extractId: ProcessRow<T>["extractId"],
): RowResult {
  switch (answer.status) {
    case "created":
    case "found": {
      const targetId =
        "targetId" in answer ? answer.targetId : (extractId ?? entityId)(answer.value);
      return typeof targetId === "string" && targetId.trim()
        ? { status: "created", targetId }
        : { status: "possibly-committed", reason: "missing-id" };
    }
    case "refused":
      return {
        status: "refused",
        reason: typeof answer.reason === "string" ? answer.reason : answer.reason.kind,
      };
    case "absent":
      return { status: answer.confirmed ? "refused" : "possibly-committed", reason: "absent" };
    case "unreadable":
      return { status: "possibly-committed", reason: "unreadable" };
    case "possibly-committed":
      return { status: "possibly-committed", reason: answer.cause };
    default:
      return assertNever(answer);
  }
}
