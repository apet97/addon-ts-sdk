/**
 * The deletions that a person can undo, each with the operations that read its record: the event table has a `_RESTORED`
 * event for the same record. By its documentation, Clockify sends a refused delivery again up to four times, the last one
 * 72 hours later, so such a deletion can arrive after the restore.
 */
const reads = {
  TIME_ENTRY_DELETED: [
    "timeEntries.get",
    "timeEntries.listForUser",
    "reports.detailed",
    "reports.summary",
    "reports.weekly",
  ],
  EXPENSE_DELETED: ["expenses.get", "expenses.list"],
};
export const undoableDeletions = Object.keys(reads);

const received = (events) =>
  undoableDeletions.filter((event) => [events].flat().includes(event));

/**
 * The proposal's risk for each webhook that gets such a deletion and cannot read its record. A webhook can also start a
 * job that reads. The spec does not say which webhook starts which job, so one job that reads the record is enough.
 */
export function lateDeletionRisks({ webhooks = {}, jobs = {} }) {
  const inJobs = Object.values(jobs).flatMap(({ uses = [] }) => uses);
  return Object.entries(webhooks).flatMap(([id, { events, uses = [] }]) =>
    received(events)
      .filter(
        (event) =>
          !reads[event].some((read) => [...uses, ...inJobs].includes(read)),
      )
      .map(
        (event) =>
          `\`webhooks.${id}\` gets \`${event}\` but calls no operation that reads the record. Clockify can send an old deletion again after a person restored the record, and the add-on then believes it. Add \`${reads[event][0]}\` to \`uses\`, unless a restored record does not matter.`,
      ),
  );
}
