import type { AddonEvent } from "../define/observe";

/** IDs that one failure message names. */
const SHOWN = 3;

const named = (ids: ReadonlySet<string>) =>
  [...ids]
    .slice(0, SHOWN)
    .map((id) => JSON.stringify(id))
    .join(", ") + (ids.size > SHOWN ? ` and ${ids.size - SHOWN} more` : "");

/**
 * The rule that `checkInvariants` adds for `jobs.progress`. An ID that no job has answers `undefined`, as a job that has
 * not started does, so a page that asks for the wrong ID shows no progress and no error. Across the runs in which a job
 * reported its progress, each handler that asks must meet a subject that reported at least once.
 */
export function progressReads<Run>() {
  const missed = new Map<string, { asked: Set<string>; reported: Set<string>; run: Run }>();
  const met = new Set<string>();
  return {
    /** Add the events of one run. */
    add(events: readonly AddonEvent[], run: Run) {
      const reads = events.filter((event) => event.type === "job-progress");
      const reported = new Set(
        reads.filter(({ askedBy }) => askedBy === undefined).map(({ subjectId }) => subjectId),
      );
      if (!reported.size) return;
      for (const { askedBy, subjectId } of reads) {
        if (askedBy === undefined) continue;
        if (reported.has(subjectId)) met.add(askedBy);
        const entry = missed.get(askedBy) ?? { asked: new Set(), reported: new Set(), run };
        entry.asked.add(subjectId);
        for (const id of reported) entry.reported.add(id);
        missed.set(askedBy, entry);
      }
    },
    /** One result for each handler that asked, with a message when no job reported under any ID that it gave. */
    results(): { readonly run: Run; readonly message?: string }[] {
      return [...missed].map(([handler, { asked, reported, run }]) => ({
        run,
        ...(!met.has(handler) && {
          message:
            `${handler} asks jobs.progress for ${named(asked)}, but no job reported its progress under such an ID. ` +
            `The jobs reported under ${named(reported)}. Give jobs.progress the subjectId of the jobs.start call. ` +
            "If the ID is right, add a step that starts its job.",
        }),
      }));
    },
  };
}
