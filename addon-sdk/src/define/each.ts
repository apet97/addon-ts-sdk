import { jobFenceErrorOf } from "../jobs/fence";
import { isOutage } from "./failures";

/** When Clockify does not answer for this many records in a row, the rest waits for the next run. */
const OUTAGE = 5;

/**
 * Do the work of a job for each record, one after the other: `await forEachRecord(users, async (user) => { … })`.
 * One record can fail for good, for example when Clockify refuses its requests or when no message can be made of it. An
 * error in `work` ends the work of that record only. The others still get theirs, and then the first error is thrown,
 * so that the run ends as failed and the next run tries again. A run that lost its job stops at once, and so does one
 * that got no answer of Clockify for five records in a row. `records` can be an async generator that reads each record
 * when its turn comes, so that the work never starts with an old one.
 */
export async function forEachRecord<T>(
  records: Iterable<T> | AsyncIterable<T>,
  work: (record: T, index: number) => Promise<unknown>,
): Promise<void> {
  const errors: unknown[] = [];
  let index = 0;
  let unanswered = 0;
  for await (const record of records) {
    try {
      await work(record, index);
      unanswered = 0;
    } catch (error) {
      if (jobFenceErrorOf(error)) throw error;
      errors.push(error);
      unanswered = (await isOutage(error)) ? unanswered + 1 : 0;
      if (unanswered === OUTAGE) break;
    }
    index++;
  }
  if (errors.length) throw errors[0];
}
