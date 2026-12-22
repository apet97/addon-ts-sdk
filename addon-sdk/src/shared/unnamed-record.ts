import type { currentRecord } from "@apet97/clockify115-sdk/operations";
import { findCause } from "./cause";

/**
 * A few writes do not name the record that they change. The start of a timer ends the one that runs, a stop ends whichever
 * runs, and the delete of an invoice line names a position. Clockify takes the record that is there when the request
 * arrives. After a pause that can be another one, so nothing sends such a write again without a look at the record.
 * `currentRecord` of the Clockify SDK says which writes these are.
 */
export type UnnamedRecord = NonNullable<ReturnType<typeof currentRecord>>;

const RATE_LIMITED = 429;

/** What the caller of such a write has to know after Clockify's rate limit refused it. */
export const readFirst = (record: UnnamedRecord) =>
  `Nothing was applied. The ${record} can be another one now: read it before you send the write again, or give writeOnce a \`read\` that does.`;

const UNNAMED = Symbol.for("@apet97/clockify-addon-sdk/unnamedRecord");

interface Marked {
  readonly [UNNAMED]: UnnamedRecord;
  /** Set when Clockify answered. */
  readonly statusCode?: number;
  readonly retryAfterMs?: number;
}

/** Mark the error of a write that was not applied, so that `writeOnce` knows which record to look at first. */
export function markUnnamed<E>(error: E, record: UnnamedRecord): E {
  if (typeof error === "object" && error !== null)
    Reflect.defineProperty(error, UNNAMED, { value: record, configurable: true });
  return error;
}

/** The same advice for a log, which shows no other text of Clockify's answer. Empty when `error` is no such refusal. */
export function readFirstOf(error: object, status: unknown): string {
  const record: unknown = Object.getOwnPropertyDescriptor(error, UNNAMED)?.value;
  const known = record === "running timer" || record === "invoice line";
  return known && status === RATE_LIMITED ? " " + readFirst(record) : "";
}

/** The marked error in the cause chain. */
export const unnamedError = (error: unknown) =>
  findCause(
    error,
    (value): value is Marked => typeof value === "object" && value !== null && UNNAMED in value,
  );
