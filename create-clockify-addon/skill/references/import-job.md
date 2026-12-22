# The job that keeps an import in step

`import-in-step.md` has its spec and rules. Read your source where it reads `ctx.storage`.

```ts
import {
  dayWindow,
  planImport,
  recordOrGone,
  timeEntriesIn,
  writeOnce,
  type ImportedPiece,
} from "@apet97/clockify-addon-sdk/define";
import {
  sql,
  sqlOptionalText,
  sqlText,
} from "@apet97/clockify-addon-sdk/stores/sql";
import { dayIn } from "@apet97/clockify115-sdk/dates";
import { timeEntryUpdate } from "@apet97/clockify115-sdk/updates";
import type { JobHandler } from "../generated/handlers.js";

/** One occurrence, with instants in UTC. */
interface Occurrence {
  /** The ID in the calendar. All occurrences of a series share it. */
  uid: string;
  /** For an event that repeats: its start in the series, also after it moved. */
  originalStart?: string;
  title: string;
  start: string;
  end: string;
}
interface Calendar {
  userId: string;
  timeZone: string;
  occurrences: Occurrence[];
  /** An admin undid the import. */
  undone?: boolean;
}
interface Entry {
  start: string;
  end: string;
  description: string;
}

const AHEAD_MS = 13 * 86_400_000;
/** The series of an occurrence, or null. */
const seriesOf = (occurrence: string) => {
  const [uid, start] = JSON.parse(occurrence) as [string, string | null];
  return start && uid;
};

/** Clockify keeps whole seconds. A fraction would look like a change by the person. */
const wholeSecond = (instant: string) =>
  new Date(Math.floor(Date.parse(instant) / 1000) * 1000).toISOString();

/** What this job writes, compares and stores. */
const contentOf = ({
  timeInterval: { start, end },
  description,
}: {
  timeInterval: { start?: string | null; end?: string | null };
  description?: string | null;
}) =>
  JSON.stringify({
    start: start && wholeSecond(start),
    end: end && wholeSecond(end),
    description: description ?? "",
  });

/** One piece for each local day of an occurrence, cut at the local midnights. */
function pieces(event: Occurrence, timeZone: string) {
  const found = [];
  const last = wholeSecond(event.end);
  for (let from = wholeSecond(event.start); from < last;) {
    const day = dayIn(Date.parse(from), timeZone);
    const midnight = wholeSecond(dayWindow(day, day, timeZone).end);
    const end = midnight < last ? midnight : last;
    found.push({
      occurrence: JSON.stringify([event.uid, event.originalStart ?? null]),
      day,
      entry: contentOf({
        timeInterval: { start: from, end },
        description: event.title,
      }),
    });
    from = end;
  }
  return found;
}

const handler: JobHandler<"jobs.sync"> = async (ctx) => {
  // Read your source here. A failed or incomplete read must throw, or it removes entries.
  const calendar = (await ctx.storage.get<Calendar>("source", "calendar"))
    ?.value;
  if (!calendar) return { status: "no calendar" };
  const { userId, timeZone, undone } = calendar;
  const events = undone ? [] : calendar.occurrences;
  const [stored = []] = await ctx.fencedAtomic([
    sql(
      "SELECT * FROM imported_pieces WHERE workspace_id = ? ORDER BY piece_day",
      [ctx.workspaceId],
    ),
  ]);
  const rows = stored.map((row) => ({
    occurrence: sqlText(row.occurrence, "occurrence"),
    day: sqlText(row.piece_day, "piece_day"),
    entryId: sqlText(row.entry_id, "entry_id"),
    written: sqlText(row.written, "written"),
    // What an open write leaves behind.
    sending: sqlOptionalText(row.sending, "sending"),
  }));
  const today = dayIn(ctx.now(), timeZone);
  // An undo covers the past days too.
  const from = (undone && rows.at(0)?.day) || today;
  const to =
    (undone && rows.at(-1)?.day) || dayIn(ctx.now() + AHEAD_MS, timeZone);

  const current = new Map<string, string>();
  // A row without an entry ID is a create that got no answer. Read its day too.
  const lost = rows.filter((row) => !row.entryId).map((row) => row.day);
  const days = [from, to, ...lost].sort();
  const window = dayWindow(days[0]!, days.at(-1)!, timeZone);
  for await (const entry of timeEntriesIn(ctx.clockify, window, {
    userId,
    types: "all",
  }))
    current.set(entry.id, contentOf(entry));
  const find = (entryId: string) =>
    recordOrGone(() => ctx.clockify.timeEntries.get({ timeEntryId: entryId }));
  /** Store a piece in place of the one before its move. A piece without an entry needs no row. */
  const save = (
    piece: ImportedPiece & { sending?: string },
    was: ImportedPiece = piece,
  ) => {
    const { occurrence, day, entryId, written, sending = null } = piece;
    const row = sql(
      "INSERT INTO imported_pieces (workspace_id, occurrence, piece_day, entry_id, written, sending) VALUES (?, ?, ?, ?, ?, ?)",
      [ctx.workspaceId, occurrence, day, entryId, written, sending],
    );
    return ctx.fencedAtomic([
      sql(
        "DELETE FROM imported_pieces WHERE workspace_id = ? AND occurrence = ? AND piece_day = ?",
        [ctx.workspaceId, was.occurrence, was.day],
      ),
      ...(written || sending ? [row] : []),
    ]);
  };

  const linked = new Set(rows.map((row) => row.entryId));
  /** The ID of an entry of no piece with this content. */
  const equalTo = (content?: string) =>
    [...current].find(([id, now]) => !linked.has(id) && now === content)?.[0] ??
    "";
  // No equal entry was there before a create, so an equal one now is its own.
  for (const row of rows)
    if (!row.entryId) linked.add((row.entryId = equalTo(row.sending)));
  /** Whether an entry of no piece has the start or the title on that day: a person can have edited it. */
  const isNear = (day: string, sending: string) => {
    const sent = JSON.parse(sending) as Entry;
    return [...current].some(([id, now]) => {
      const { start, description } = JSON.parse(now) as Entry;
      return (
        !linked.has(id) &&
        dayIn(Date.parse(start), timeZone) === day &&
        (start === sent.start ||
          (description && description === sent.description))
      );
    });
  };
  const done = { created: 0, updated: 0, removed: 0, theirs: 0, unresolved: 0 };
  const unsure = new Set<string>();
  const known = [];
  for (const { sending, ...piece } of rows) {
    const { entryId } = piece;
    if (!entryId && sending && isNear(piece.day, sending)) {
      // A second create could book it twice. A person decides.
      unsure.add(piece.occurrence);
      done.unresolved++;
      continue;
    }
    const open = sending !== undefined;
    const due = open || (piece.day >= from && piece.day <= to);
    if (due && entryId && !current.has(entryId)) {
      // A person can have moved it outside the list. Only one that Clockify does not find was deleted.
      const entry = await find(entryId);
      if (entry) current.set(entryId, contentOf(entry));
    }
    if (open) {
      // What the write of an earlier run left behind is no change by the person.
      if (sending === (current.get(entryId) ?? "")) piece.written = sending;
      await save(piece);
      if (!piece.written) continue;
    }
    known.push(piece);
  }
  const sure = ({ occurrence }: { occurrence: string }) =>
    undone || !unsure.has(occurrence);
  const plan = planImport({
    window: { from, to },
    // Also the days before the window: they show whether an event moved.
    source: events.flatMap((event) => pieces(event, timeZone)).filter(sure),
    stored: known.filter(sure),
    current,
    fingerprint: (content) => content,
    seriesOf,
  });

  /** Update or delete the entry. Returns the number of applied changes. */
  const change = async (
    piece: ImportedPiece,
    was: ImportedPiece,
    sending = "",
  ) => {
    await save({ ...piece, sending }, was);
    const { status } = await writeOnce(
      async (now) =>
        sending
          ? ctx.clockify.timeEntries.update({
              timeEntryId: piece.entryId,
              body: timeEntryUpdate.body(now, JSON.parse(sending) as Entry),
            })
          : ctx.clockify.timeEntries.delete({ timeEntryId: piece.entryId }),
      {
        extractId: false,
        // Undefined when the entry is no longer what this job read.
        async read() {
          const now = await find(piece.entryId);
          const same = now && contentOf(now) === current.get(piece.entryId);
          return same ? now : undefined;
        },
      },
    );
    if (status === "applied") {
      await save({ ...piece, written: sending });
      return 1;
    }
    // An unresolved write can have arrived, so its row keeps "sending".
    if (status !== "unresolved") await save(piece);
    if (status !== "not-needed") done.unresolved++;
    return 0;
  };
  for (const row of plan.left)
    // Without the new place, the next run books the event again.
    if (row.moved) await save({ ...row, ...row.moved }, row);
  for (const { entry, was, ...place } of plan.update)
    done.updated += await change({ ...was, ...place }, was, entry);
  for (const piece of plan.remove) done.removed += await change(piece, piece);
  for (const { entry: sending, ...place } of plan.create) {
    const same = equalTo(sending);
    if (same) {
      // The person made this entry: never change or delete it.
      linked.add(same);
      done.theirs++;
      continue;
    }
    const piece = { ...place, entryId: "", written: "" };
    await save({ ...piece, sending });
    const result = await writeOnce(() =>
      ctx.clockify.timeEntries.createForUser({
        userId,
        ...(JSON.parse(sending) as Entry),
      }),
    );
    if (result.status === "applied") {
      await save({ ...piece, entryId: result.value.id, written: sending });
      done.created++;
    } else {
      if (result.status !== "unresolved") await save(piece);
      done.unresolved++;
    }
  }
  // Show plan.left, plan.held and unresolved events on a page: a person decides.
  return {
    ...done,
    left: plan.left.length,
    deleted: plan.left.filter(({ by }) => by === "deleted").length,
    held: plan.held.length,
  };
};
export default handler;
```
