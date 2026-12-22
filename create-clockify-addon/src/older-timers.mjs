/** The list of every timer that runs now, for all users, however long ago it started. */
const everyTimer = "timeEntries.listInProgress";
/** The operations that change a time entry. */
const entryWrites = /^timeEntries\.(?!get|list)/;

/**
 * A read of the running timers of a period in an add-on that never lists the timers that run now. The read gives only
 * the entries that start in the period, so a timer from before it is missing without an error.
 *
 * It matters to code that uses the end of an entry, as for hours, overlaps and long shifts, and to a number of timers.
 * Code that only edits the entries of the period needs no older one, and `skipped` in the spec says that no timer counts.
 * `reader` is the function that reads the period. With `unasked` it always gives the timers, so the code does not show
 * that it wants them, and only an answer in the spec that counts them does.
 * `readsEnd` says whether the handler uses the end of an entry, and `calls` holds its calls: both are complete when the
 * check asks.
 */
export const olderTimers = ({ calls, readsEnd, reader, unasked }) => ({
  code: "E_OLDER_TIMERS",
  escape: "older-timers",
  applies: (_, { spec, ...addon }) =>
    (spec.decisions?.["period.runningTimers"]?.choice ??
      (unasked ? "skipped" : undefined)) !== "skipped" &&
    !addon.calls(everyTimer) &&
    (!calls.some(({ operation }) => entryWrites.test(operation)) || readsEnd()),
  says: (id, at) =>
    `${id} reads the running timers of a period at ${at}, and no code of the add-on calls ${everyTimer}.`,
  advice: `${reader} gives only the timers that started in the period. One that began before it is missing without an error, however long it has run. Read listAll(ctx.clockify.${everyTimer}) too: it gives every timer that runs now. Take from it the timers that started before the period, because ${reader} gives the others already. When only entries that start in the period matter, write a // older-timers: <reason> comment above the line.`,
});
