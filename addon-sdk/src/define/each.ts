import { jobFenceErrorOf } from "../jobs/fence";

/** With this many failures and no success, Clockify itself does not answer, so the rest waits for the next run. */
const OUTAGE = 5;

/**
 * Do the work of a job for each record, one after the other: `await forEachRecord(users, async (user) => { … })`.
 * Clockify can refuse the requests of one record for good, for example one project's task list. An error in `work` ends
 * the work of that record only. The others still get theirs, and then the first error is thrown, so that the run ends
 * as failed and the next run tries again. A run that lost its job stops at once, and so does one whose first five
 * records all failed.
 */
export async function forEachRecord<T>(
  records: Iterable<T>,
  work: (record: T, index: number) => Promise<unknown>,
): Promise<void> {
  const errors: unknown[] = [];
  let index = 0;
  for (const record of records) {
    try {
      await work(record, index);
    } catch (error) {
      if (jobFenceErrorOf(error)) throw error;
      errors.push(error);
      if (errors.length === OUTAGE && index === OUTAGE - 1) break;
    }
    index++;
  }
  if (errors.length) throw errors[0];
}
