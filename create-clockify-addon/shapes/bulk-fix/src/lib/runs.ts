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

/** One fix: the entries that an admin chose, the text and the outcome for each entry. */
export interface Run {
  readonly id: string;
  readonly startedAt: number;
  readonly text: string;
  readonly outcomes: Readonly<Record<string, Outcome>>;
}

/** Whether an entry of the fix has no outcome yet. */
export const unfinished = ({ outcomes }: Run): boolean =>
  Object.values(outcomes).includes("waiting");
