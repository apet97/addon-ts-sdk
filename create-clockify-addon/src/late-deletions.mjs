/**
 * The deletions that a person can undo, each with the operations that read its record: the event table has a `_RESTORED`
 * event for the same record. Clockify sends a refused delivery again for up to 24 hours, so such a deletion can arrive
 * after the restore.
 */
const reads = {
  TIME_ENTRY_DELETED: ["timeEntries.get", "timeEntries.listForUser"],
  EXPENSE_DELETED: ["expenses.get", "expenses.list"],
};
export const undoableDeletions = Object.keys(reads);

const received = (events) =>
  undoableDeletions.filter((event) => [events].flat().includes(event));

/** What the stub of a webhook handler says about each deletion that a person can undo. */
export function lateDeletionComment(events) {
  return received(events)
    .map(
      (event) =>
        `// ${event} can arrive after a person restored the record. Read the record on a deletion too.
// Believe the deletion only when Clockify does not have the record (\`classifyClockifyError(error)?.code === "not_found"\`),
// not after another refusal, such as 401 or 403. The offline Clockify answers 501 to the read of a deleted record.
`,
    )
    .join("");
}

/** The proposal's risk for each webhook that gets such a deletion and cannot read its record. */
export function lateDeletionRisks(webhooks = {}) {
  return Object.entries(webhooks).flatMap(([id, { events, uses = [] }]) =>
    received(events)
      .filter((event) => !reads[event].some((read) => uses.includes(read)))
      .map(
        (event) =>
          `\`webhooks.${id}\` gets \`${event}\` but calls no operation that reads the record. Clockify can send an old deletion again after a person restored the record, and the add-on then believes it. Add \`${reads[event][0]}\` to \`uses\`, unless a restored record does not matter.`,
      ),
  );
}
