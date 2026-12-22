import { looksLikeClockifyId } from "@apet97/clockify115-sdk/resolve";

/** The storage collection of the fixes that an admin started, by run ID. Uninstall deletes it. */
export const RUNS = "runs";
/** The most entries in one fix. */
export const MAX_ENTRIES = 200;

export type Outcome =
  | "waiting"
  | "fixed"
  | "already right"
  | "deleted"
  | "not sent"
  | "unknown"
  /** Clockify refuses the entry as it would be after the fix, for this reason. */
  | `refused: ${string}`;

/**
 * What the page says about an entry, so that an admin finds it in Clockify. The storage takes a type here and no
 * interface, because an interface can get more fields.
 */
export type Shown = {
  readonly id: string;
  readonly userId: string;
  readonly start: string;
  readonly milliseconds: number;
};

/** One fix: the text, and the entries that an admin chose with the outcome for each. */
export interface Run {
  readonly id: string;
  readonly startedAt: number;
  readonly text: string;
  readonly entries: readonly (Shown & { readonly outcome: Outcome })[];
}

/** Whether an entry of the fix has no outcome yet. */
export const unfinished = ({ entries }: Run): boolean =>
  entries.some(({ outcome }) => outcome === "waiting");

/**
 * The value of an entry's tick box. The form sends it back, so the last fix also names an entry that is deleted or that
 * Clockify does not give.
 */
export const choiceOf = ({ id, userId, start, milliseconds }: Shown) =>
  [id, userId, start, milliseconds].join(" ");

/**
 * Read the value of a tick box, or undefined when it is not one. A person can change it in the browser, so the job
 * takes only the ID from it and reads the entry in Clockify.
 */
export function readChoice(choice: string): Shown | undefined {
  const [id = "", userId = "", start = "", time = ""] = choice.split(" ");
  const milliseconds = Number(time);
  return [id, userId].every(looksLikeClockifyId) &&
    [Date.parse(start), milliseconds].every(Number.isFinite)
    ? { id, userId, start, milliseconds }
    : undefined;
}
