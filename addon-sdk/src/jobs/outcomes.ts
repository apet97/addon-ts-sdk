import { assertNever } from "../shared/assert-never";

export type WriteOutcome<T = unknown> =
  | { readonly status: "created"; readonly value: T }
  | { readonly status: "created"; readonly targetId: string }
  | { readonly status: "refused"; readonly reason: string | { readonly kind: string } }
  | { readonly status: "possibly-committed"; readonly cause: string };

export type ReadbackOutcome<T = unknown> =
  | { readonly status: "found"; readonly value: T }
  | { readonly status: "absent" }
  | { readonly status: "unreadable"; readonly reason: string };

type Awaitable<T> = T | Promise<T>;

export interface ProcessRow<T = unknown> {
  readonly rowKey: string;
  readonly marker: string;
  readonly send: (marker: string) => Awaitable<WriteOutcome<T>>;
  /** Search for the stored marker. Return absent only after a complete search. */
  readonly readBack?: (marker: string) => Awaitable<ReadbackOutcome<T> | WriteOutcome<T>>;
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
      return { status: "refused", reason: "absent" };
    case "unreadable":
      return { status: "possibly-committed", reason: "unreadable" };
    case "possibly-committed":
      return { status: "possibly-committed", reason: answer.cause };
    default:
      return assertNever(answer);
  }
}
