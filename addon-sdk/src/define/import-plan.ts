/** One piece of time that the source has now. An event of several days has one piece for each day. */
export interface ImportPiece<T> {
  /**
   * The same for the same piece in every read of the source: the source's ID of the event, the original start of the
   * occurrence for an event that repeats, and the day. Never a row number or a day alone.
   */
  readonly key: string;
  /** The day of the piece, as YYYY-MM-DD. */
  readonly day: string;
  /** The entry that Clockify should have for this piece. */
  readonly entry: T;
}

/** What the add-on stored for a piece when it last wrote it to Clockify. */
export interface ImportedPiece {
  readonly key: string;
  readonly day: string;
  readonly entryId: string;
  /** `fingerprint` of the entry that the add-on wrote. */
  readonly written: string;
}

export interface ImportPlanInput<T> {
  /** The first and the last day that the complete read of the source covers, as YYYY-MM-DD. */
  readonly window: { readonly from: string; readonly to: string };
  /** Every piece of the source in the window. An incomplete read removes entries, so throw instead of passing one. */
  readonly source: readonly ImportPiece<T>[];
  /** Every piece that the add-on stored. Those of other days stay as they are. */
  readonly stored: readonly ImportedPiece[];
  /** The entries that Clockify has now, by entry ID. An ID that is missing was deleted in Clockify. */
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
}

/**
 * What to write so that Clockify follows a source outside it, such as a calendar. It only decides; the add-on writes.
 *
 * It matches by `key`, so a piece that moves, becomes longer or shorter is an update, a day that an event lost is a
 * removal and a day that it gained is a create. An entry that a person changed or deleted in Clockify is left alone,
 * also when the source changes later or loses the piece. Keep the stored row of such a piece: without it, the next
 * run creates the entry again. Stored pieces outside `window` are not touched, because the source was not read there.
 */
export function planImport<T>(input: ImportPlanInput<T>): ImportPlan<T> {
  const { window, source, current, fingerprint } = input;
  const inWindow = ({ day }: { readonly day: string }) => day >= window.from && day <= window.to;
  const wanted = new Map<string, ImportPiece<T>>();
  for (const piece of source) {
    if (!inWindow(piece))
      throw new RangeError(`The piece ${piece.key} is on ${piece.day}, outside the window.`);
    if (wanted.has(piece.key))
      throw new TypeError(
        `Two pieces of the source have the key ${piece.key}. Add the original start of the occurrence, or the day.`,
      );
    wanted.set(piece.key, piece);
  }
  const create = new Map(wanted);
  const update: (ImportPiece<T> & { readonly entryId: string })[] = [];
  const remove: ImportedPiece[] = [];
  const left: ImportPlan<T>["left"][number][] = [];
  for (const row of input.stored) {
    const piece = wanted.get(row.key);
    create.delete(row.key);
    if (!piece && !inWindow(row)) continue;
    const now = current.get(row.entryId);
    if (now === undefined) left.push({ ...row, by: "deleted" });
    else if (piece && fingerprint(now) === fingerprint(piece.entry)) {
      // The entry already is what the source says. After a lost answer to an update, store it as written.
      if (row.written !== fingerprint(now)) update.push({ ...piece, entryId: row.entryId });
    } else if (fingerprint(now) !== row.written) left.push({ ...row, by: "changed" });
    else if (piece) update.push({ ...piece, entryId: row.entryId });
    else remove.push(row);
  }
  return { create: [...create.values()], update, remove, left };
}
