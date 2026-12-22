/**
 * The deletions that a person can undo: the event table has a `_RESTORED` event for the same record. Clockify sends a
 * refused delivery again for up to 24 hours, so such a deletion can arrive after the restore.
 */
export const undoableDeletions = ["TIME_ENTRY_DELETED", "EXPENSE_DELETED"];

const received = (events) =>
  undoableDeletions.filter((event) => [events].flat().includes(event));

/** What the stub of a webhook handler says about each deletion that a person can undo. */
export function lateDeletionComment(events) {
  return received(events)
    .map(
      (event) =>
        `// ${event} can arrive after a person restored the record. Read the record on a deletion too, and
// believe the deletion only when Clockify refuses the read.
`,
    )
    .join("");
}

/** The proposal's risk for each webhook that gets such a deletion and can read nothing. */
export function lateDeletionRisks(webhooks = {}) {
  return Object.entries(webhooks).flatMap(([id, { events, uses }]) =>
    uses?.length
      ? []
      : received(events).map(
          (event) =>
            `\`webhooks.${id}\` gets \`${event}\` but calls no operation. Clockify can send an old deletion again after a person restored the record, and the add-on then believes it. Add an operation that reads the record to \`uses\`, unless a restored record does not matter.`,
        ),
  );
}
