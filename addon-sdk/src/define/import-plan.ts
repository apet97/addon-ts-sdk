/** One piece of time that the source has now. An event of several days has one piece for each day. */
export interface ImportPiece<T> {
  /**
   * The event that the piece belongs to, the same in every read of the source, also after the event moves: the source's
   * ID of the event and, for an event that repeats, the original start of the occurrence. Never a row number or a time
   * that changes when the event moves.
   */
  readonly occurrence: string;
  /** The day of the piece, as YYYY-MM-DD. */
  readonly day: string;
  /** The entry that Clockify should have for this piece. */
  readonly entry: T;
}

/** What the add-on stored for a piece when it last wrote it to Clockify. */
export interface ImportedPiece {
  readonly occurrence: string;
  readonly day: string;
  readonly entryId: string;
  /** `fingerprint` of the entry that the add-on wrote. */
  readonly written: string;
}

export interface ImportPlanInput<T> {
  /** The first and the last day to write, as YYYY-MM-DD. */
  readonly window: { readonly from: string; readonly to: string };
  /**
   * Every piece of each event that has a day in the window. Pass its days outside the window too: they show that the
   * event still covers them and did not move. An incomplete read removes entries, so throw instead of passing one.
   */
  readonly source: readonly ImportPiece<T>[];
  /** Every piece that the add-on stored, of all days. */
  readonly stored: readonly ImportedPiece[];
  /**
   * The entries that Clockify has now, by entry ID: those in the window, and each stored one that a person moved out of
   * it. Read a stored entry that the list of the window lacks by its ID: one that is missing here counts as deleted.
   */
  readonly current: ReadonlyMap<string, T>;
  /** A text that is equal for two entries exactly when the fields that the add-on writes are equal. */
  fingerprint(entry: T): string;
}

export interface ImportPlan<T> {
  readonly create: readonly ImportPiece<T>[];
  /** The source changed and the person did not: write `entry` to `entryId`. */
  readonly update: readonly (ImportPiece<T> & { readonly entryId: string })[];
  /** The source no longer has the piece and the person did not change its entry: delete the entry. */
  readonly remove: readonly ImportedPiece[];
  /** The person changed or deleted the entry in Clockify. Their change wins: write nothing, and say so on the page. */
  readonly left: readonly (ImportedPiece & { readonly by: "changed" | "deleted" })[];
  /**
   * The event moved here from a day whose entry stays: a person changed or deleted it, or the day is outside the window.
   * To create this piece would book the event twice, so write nothing, and say so on the page.
   */
  readonly held: readonly ImportPiece<T>[];
}

/**
 * What to write so that Clockify follows a source outside it, such as a calendar. It only decides; the add-on writes.
 *
 * It matches by `occurrence` and `day`, so a piece that becomes longer or shorter is an update, a day that an event lost
 * is a removal and a day that it gained is a create. An entry that a person changed or deleted in Clockify is left
 * alone, also when the source changes later or loses the piece, and an event that moves away from it is `held`. Keep the
 * stored row of such a piece: without it, the next run creates the entry again. Entries outside `window` are not touched.
 */
export function planImport<T>(input: ImportPlanInput<T>): ImportPlan<T> {
  const { window, source, current, fingerprint } = input;
  const inWindow = ({ day }: { readonly day: string }) => day >= window.from && day <= window.to;
  const keyOf = ({ occurrence, day }: { readonly occurrence: string; readonly day: string }) =>
    JSON.stringify([occurrence, day]);
  const wanted = new Map<string, ImportPiece<T>>();
  for (const piece of source) {
    const key = keyOf(piece);
    if (wanted.has(key))
      throw new TypeError(
        `The source has two pieces of ${piece.occurrence} on ${piece.day}. Add the original start to the occurrence of an event that repeats.`,
      );
    wanted.set(key, piece);
  }
  const update: (ImportPiece<T> & { readonly entryId: string })[] = [];
  const remove: ImportedPiece[] = [];
  const left: ImportPlan<T>["left"][number][] = [];
  const known = new Set<string>();
  /** The events with an entry that stays on a day that the event left. */
  const stays = new Set<string>();
  for (const row of input.stored) {
    const key = keyOf(row);
    known.add(key);
    const piece = wanted.get(key);
    if (!inWindow(row)) {
      if (!piece) stays.add(row.occurrence);
      continue;
    }
    const now = current.get(row.entryId);
    if (piece && now !== undefined && fingerprint(now) === fingerprint(piece.entry)) {
      // The entry already is what the source says. After a lost answer to an update, store it as written.
      if (row.written !== fingerprint(now)) update.push({ ...piece, entryId: row.entryId });
    } else if (now === undefined || fingerprint(now) !== row.written) {
      left.push({ ...row, by: now === undefined ? "deleted" : "changed" });
      if (!piece) stays.add(row.occurrence);
    } else if (piece) update.push({ ...piece, entryId: row.entryId });
    else remove.push(row);
  }
  const added = [...wanted].filter(([key, piece]) => inWindow(piece) && !known.has(key));
  const pieces = (held: boolean) =>
    added.map(([, piece]) => piece).filter((piece) => stays.has(piece.occurrence) === held);
  return { create: pieces(false), update, remove, left, held: pieces(true) };
}
