interface Place {
  /**
   * The event that the piece belongs to, the same in every read of the source, also after the event moves: the source's
   * ID of the event and, for an event that repeats, the original start of the occurrence. Never a row number or a time
   * that changes when the event moves.
   */
  readonly occurrence: string;
  /** The day of the piece, as YYYY-MM-DD. */
  readonly day: string;
}

/** One piece of time that the source has now. An event of several days has one piece for each day. */
export interface ImportPiece<T> extends Place {
  /** The entry that Clockify should have for this piece. */
  readonly entry: T;
}

/** What the add-on stored for a piece when it last wrote it to Clockify. */
export interface ImportedPiece extends Place {
  readonly entryId: string;
  /** `fingerprint` of the entry that the add-on wrote. */
  readonly written: string;
}

export interface ImportPlanInput<T> {
  /** The first and the last day to write, as YYYY-MM-DD. */
  readonly window: { readonly from: string; readonly to: string };
  /**
   * Every piece of each event that has a day in the window. Pass its days outside the window too: they show that the
   * event still covers them and did not move. Pass the neighbours of an event of a series too: they show how far apart
   * its events are. An incomplete read removes entries, so throw instead of passing one.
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
  /**
   * The series of an occurrence, such as the source's ID of the event without the original start, or `null` for an event
   * that does not repeat. When a person moves a whole series, or one event and all that follow it, the original starts
   * change, so the source has other occurrences. Only the series shows that they are the events that the add-on knows.
   */
  seriesOf(occurrence: string): string | null;
}

export interface ImportPlan<T> {
  readonly create: readonly ImportPiece<T>[];
  /**
   * The source changed and the person did not: write `entry` to `entryId`, then store this piece in place of `was`. When
   * the event moved, `was` has another day or occurrence.
   */
  readonly update: readonly (ImportPiece<T> & {
    readonly entryId: string;
    readonly was: ImportedPiece;
  })[];
  /** The source no longer has the piece and the person did not change its entry: delete the entry. */
  readonly remove: readonly ImportedPiece[];
  /**
   * The person changed or deleted the entry in Clockify. Their change wins: write nothing, and say so on the page. When
   * the event moved too, `moved` is its new place: store this row there, so that no later run books the event again.
   */
  readonly left: readonly (ImportedPiece & {
    readonly by: "changed" | "deleted";
    readonly moved?: ImportPiece<T>;
  })[];
  /**
   * To create this piece could book an event twice, so write nothing, and say so on the page. The event moved here from a
   * day outside the window, where its entry stays. Or a series has one stored event, which the source lost and whose entry
   * a person changed or deleted, and this one new event: it moved here, or this is the next one of the series. A later
   * run creates the piece when the source shows a third event, or when the lost one has left the window.
   */
  readonly held: readonly ImportPiece<T>[];
}

const DAY_MS = 86_400_000;
const daysFrom = (a: Place, b: Place) => (Date.parse(b.day) - Date.parse(a.day)) / DAY_MS;

/** One or more values for each key. A value without a key is left out. */
function groups<V>(
  values: Iterable<V>,
  keyOf: (value: V) => string | null,
): Map<string, [V, ...V[]]> {
  const found = new Map<string, [V, ...V[]]>();
  for (const value of values) {
    const key = keyOf(value);
    if (key === null) continue;
    const group = found.get(key);
    if (group) group.push(value);
    else found.set(key, [value]);
  }
  return found;
}

/** The pieces of each event, all in the order of their days. */
function eventsOf<P extends Place>(pieces: readonly P[]) {
  const place = ({ day, occurrence }: P) => day + occurrence;
  const ordered = [...pieces].sort((a, b) => (place(a) < place(b) ? -1 : 1));
  return groups(ordered, ({ occurrence }) => occurrence);
}

/** The fewest days from one event of a series to the next. */
function stepOf(events: readonly (readonly [Place, ...Place[]])[] = []) {
  let step = Infinity;
  for (let index = 1; index < events.length; index++) {
    const days = daysFrom(events[index - 1]![0], events[index]![0]);
    if (days > 0) step = Math.min(step, days);
  }
  return step;
}

/** The new place of each stored piece that the source lost because its event moved. */
function movesOf<T>(
  { stored, source, seriesOf }: ImportPlanInput<T>,
  lost: readonly ImportedPiece[],
  gained: readonly ImportPiece<T>[],
  inWindow: (piece: Place) => boolean,
) {
  const moves = new Map<ImportedPiece, ImportPiece<T>>();
  /** The new places that can also be the next event of the series, because nothing shows its step. */
  const unsure = new Set<ImportPiece<T>>();
  const move = (rows: readonly ImportedPiece[], pieces: readonly ImportPiece<T>[]) => {
    pieces.slice(0, rows.length).forEach((piece, index) => moves.set(rows[index]!, piece));
  };

  const lostEvents = eventsOf(lost);
  const newEvents = eventsOf(gained);
  for (const [occurrence, pieces] of newEvents) move(lostEvents.get(occurrence) ?? [], pieces);

  const storedEvents = eventsOf(stored);
  const sourceEvents = eventsOf(source);
  const bySeries = <P extends Place>(events: Iterable<[P, ...P[]]>) =>
    groups(events, ([{ occurrence }]) => seriesOf(occurrence));
  const before = bySeries(
    [...eventsOf(lost.filter(inWindow)).values()].filter(
      ([{ occurrence }]) => !sourceEvents.has(occurrence),
    ),
  );
  const after = bySeries(
    [...newEvents.values()].filter(([{ occurrence }]) => !storedEvents.has(occurrence)),
  );
  const storedSeries = bySeries(storedEvents.values());
  const sourceSeries = bySeries(sourceEvents.values());
  for (const [series, events] of after) {
    // A new event a whole step away is the next one of the series. It did not move there.
    const step = Math.min(stepOf(storedSeries.get(series)), stepOf(sourceSeries.get(series)));
    let next = 0;
    for (const rows of before.get(series) ?? []) {
      const days = () => (next < events.length ? daysFrom(rows[0], events[next]![0]) : Infinity);
      while (days() <= -step) next++;
      if (days() >= step) continue;
      const event = events[next++]!;
      if (step === Infinity && daysFrom(rows[0], event[0]) !== 0)
        for (const piece of event) unsure.add(piece);
      move(rows, event);
    }
  }
  return { moves, unsure };
}

/**
 * What to write so that Clockify follows a source outside it, such as a calendar. It only decides; the add-on writes.
 *
 * It matches by `occurrence` and `day`, so a piece that becomes longer or shorter is an update, a day that an event
 * lost is a removal and a day that it gained is a create. An event that lost one day and gained another has moved, and
 * its entry moves with it. So has an event of a series that the source no longer has, when a new one of the same series
 * is less than one step of the series away. With one event on each side the step is unknown: see `held`. An entry that
 * a person changed or deleted in Clockify is left alone, also when the source changes, moves or loses the piece. Keep
 * the stored row of such a piece: without it, the next run creates the entry again. Entries outside `window` are not
 * touched.
 */
export function planImport<T>(input: ImportPlanInput<T>): ImportPlan<T> {
  const { window, source, stored, current, fingerprint } = input;
  const inWindow = ({ day }: Place) => day >= window.from && day <= window.to;
  const keyOf = ({ occurrence, day }: Place) => JSON.stringify([occurrence, day]);
  const wanted = new Map<string, ImportPiece<T>>();
  for (const piece of source) {
    const key = keyOf(piece);
    if (wanted.has(key))
      throw new TypeError(
        `The source has two pieces of ${piece.occurrence} on ${piece.day}. Add the original start to the occurrence of an event that repeats.`,
      );
    wanted.set(key, piece);
  }
  const known = new Set(stored.map(keyOf));
  const lost = stored.filter((row) => !wanted.has(keyOf(row)));
  const gained = source.filter((piece) => inWindow(piece) && !known.has(keyOf(piece)));
  const { moves, unsure } = movesOf(input, lost, gained, inWindow);

  const update: ImportPlan<T>["update"][number][] = [];
  const remove: ImportedPiece[] = [];
  const left: ImportPlan<T>["left"][number][] = [];
  const held: ImportPiece<T>[] = [];
  for (const row of stored) {
    const moved = moves.get(row);
    const piece = moved ?? wanted.get(keyOf(row));
    if (!inWindow(row)) {
      if (moved) held.push(moved);
      continue;
    }
    const entry = current.get(row.entryId);
    const now = entry === undefined ? undefined : fingerprint(entry);
    if (piece && now === fingerprint(piece.entry)) {
      // The entry already is what the source says. After a lost answer to an update, store it as written.
      if (moved || row.written !== now) update.push({ ...piece, entryId: row.entryId, was: row });
    } else if (now !== row.written) {
      const by = now === undefined ? "deleted" : "changed";
      const unknown = moved && unsure.has(moved);
      if (unknown) held.push(moved);
      left.push({ ...row, by, ...(moved && !unknown && { moved }) });
    } else if (piece) update.push({ ...piece, entryId: row.entryId, was: row });
    else remove.push(row);
  }
  const taken = new Set(moves.values());
  return { create: gained.filter((piece) => !taken.has(piece)), update, remove, left, held };
}
