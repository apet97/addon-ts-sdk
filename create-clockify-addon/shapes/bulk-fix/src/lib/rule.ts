/** The fields of a time entry that the rule reads. */
export interface Checked {
  readonly description?: string | null;
}

/** Whether an entry is wrong. The page lists these entries, and the job reads each one again before it changes it. */
export const wrong = (entry: Checked): boolean => !entry.description?.trim();

/** The fields that make a wrong entry right. The job keeps every other field of the entry. */
export const change = (text: string) => ({ description: text });
