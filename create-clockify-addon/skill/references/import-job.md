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

/** One occurrence in the calendar, with instants in UTC. */
interface Occurrence {
  /** The event's own ID in the calendar. All occurrences of a series share it. */
  uid: string;
  /** Only for an event that repeats: its start in the series, which stays when the occurrence moves. */
  originalStart?: string;
  title: string;
  start: string;
  end: string;
}
interface Calendar {
  userId: string;
  timeZone: string;
  occurrences: Occurrence[];
  /** An admin undid the import. The job takes back its own entries, and creates none until this is gone. */
  undone?: boolean;
}
interface Entry {
  start: string;
  end: string;
  description: string;
}

const DAY_MS = 86_400_000;
const DAYS_AHEAD = 13;
/** The series of an occurrence, or null for an event that does not repeat. */
const seriesOf = (occurrence: string) => {
  const [uid, start] = JSON.parse(occurrence) as [string, string | null];
  return start && uid;
};

/** Clockify keeps whole seconds. A fraction would look like a change by the person in the next run. */
const wholeSecond = (instant: string) =>
  new Date(Math.floor(Date.parse(instant) / 1000) * 1000).toISOString();

/** What this job writes, compares and stores. A running timer has no end, so it never equals a written entry. */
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
  // Read your source here, completely or not at all: a failed read must throw. An incomplete one removes entries.
  const calendar = (await ctx.storage.get<Calendar>("source", "calendar"))
    ?.value;
  if (!calendar) return { status: "no calendar" };
  const { userId, timeZone, undone } = calendar;
  const [stored = []] = await ctx.fencedAtomic([
    sql(
      "SELECT occurrence, piece_day, entry_id, written, sending FROM imported_pieces WHERE workspace_id = ? ORDER BY piece_day",
      [ctx.workspaceId],
    ),
  ]);
  const rows = stored.map((row) => ({
    occurrence: sqlText(row.occurrence, "occurrence"),
    day: sqlText(row.piece_day, "piece_day"),
    entryId: sqlText(row.entry_id, "entry_id"),
    written: sqlText(row.written, "written"),
    // What a write leaves behind, as long as its outcome is not known.
    sending: sqlOptionalText(row.sending, "sending"),
  }));
  const today = dayIn(ctx.now(), timeZone);
  let from = today;
  let to = dayIn(ctx.now() + DAYS_AHEAD * DAY_MS, timeZone);
  if (undone) {
    // An undo covers every day with a stored piece, the past ones too.
    from = rows.at(0)?.day ?? today;
    to = rows.at(-1)?.day ?? today;
  }

  const current = new Map<string, string>();
  // A row without an entry ID is a create that got no answer. Read its day too, also when that day is over.
  const days = rows.filter((row) => !row.entryId).map((row) => row.day);
  days.push(from, to);
  days.sort();
  const window = dayWindow(days.at(0) ?? from, days.at(-1) ?? to, timeZone);
  for await (const entry of timeEntriesIn(ctx.clockify, window, {
    userId,
    types: "all",
  }))
    current.set(entry.id, contentOf(entry));
  /** The entry as it is now, or undefined when Clockify does not find it. */
  const find = (entryId: string) =>
    recordOrGone(() => ctx.clockify.timeEntries.get({ timeEntryId: entryId }));
  /** Store a piece in place of the one before its move. A piece without an entry needs no row. */
  const save = (
    piece: ImportedPiece & { sending?: string },
    was: ImportedPiece = piece,
  ) => {
    const { occurrence, day, entryId, written, sending = null } = piece;
    const statements = [
      sql(
        "DELETE FROM imported_pieces WHERE workspace_id = ? AND occurrence = ? AND piece_day = ?",
        [ctx.workspaceId, was.occurrence, was.day],
      ),
    ];
    if (written || sending)
      statements.push(
        sql(
          "INSERT INTO imported_pieces (workspace_id, occurrence, piece_day, entry_id, written, sending) VALUES (?, ?, ?, ?, ?, ?)",
          [ctx.workspaceId, occurrence, day, entryId, written, sending],
        ),
      );
    return ctx.fencedAtomic(statements);
  };

  const linked = new Set(rows.map((row) => row.entryId));
  /** The ID of an entry with this content that no stored piece has. */
  const equalTo = (content?: string) =>
    [...current].find(([id, now]) => !linked.has(id) && now === content)?.[0] ??
    "";
  const known = [];
  for (const { sending, ...piece } of rows) {
    // No equal entry was there before a create, so an equal one now is its own.
    const entryId = (piece.entryId ||= equalTo(sending));
    const open = sending !== undefined;
    const due = open || (piece.day >= from && piece.day <= to);
    if (due && entryId && !current.has(entryId)) {
      // The list lacks an entry that a person moved outside it, or whose timer runs again. Only an entry that Clockify
      // does not find was deleted.
      const entry = await find(entryId);
      if (entry) current.set(entryId, contentOf(entry));
    }
    if (open) {
      // An earlier run sent a write, and then it stopped or lost the answer. What the write left behind is no change by
      // the person.
      if (sending === (current.get(entryId) ?? "")) piece.written = sending;
      await save(piece);
      if (!piece.written) continue;
      linked.add(entryId);
    }
    known.push(piece);
  }
  const plan = planImport({
    window: { from, to },
    // Every day of each event, also before the window: they show whether it moved. An undo wants none.
    source: undone
      ? []
      : calendar.occurrences.flatMap((event) => pieces(event, timeZone)),
    stored: known,
    current,
    fingerprint: (content) => content,
    seriesOf,
  });

  /** The entry right before a write, or undefined when it is no longer what this job read. */
  const unchanged = async (entryId: string) => {
    const now = await find(entryId);
    return now && contentOf(now) === current.get(entryId) ? now : undefined;
  };

  let created = 0;
  let updated = 0;
  let removed = 0;
  let theirs = 0;
  let unresolved = 0;
  /** Write what the source wants, or delete the entry. Returns how many changes were applied. */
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
      { read: () => unchanged(piece.entryId), extractId: false },
    );
    if (status === "applied") {
      await save({ ...piece, written: sending });
      return 1;
    }
    // An unresolved write can have arrived, so its row keeps "sending" for the next run.
    if (status !== "unresolved") await save(piece);
    if (status !== "not-needed") unresolved++;
    return 0;
  };
  for (const row of plan.left)
    // The person keeps their version. Store the row at the new place, or the next run books the event again.
    if (row.moved) await save({ ...row, ...row.moved }, row);
  for (const { entry, was, ...place } of plan.update)
    updated += await change({ ...was, ...place }, was, entry);
  for (const piece of plan.remove) removed += await change(piece, piece);
  for (const { entry: sending, ...place } of plan.create) {
    const same = equalTo(sending);
    if (same) {
      // The person made this entry. Add no second one, and store nothing: this job never changes or deletes it.
      linked.add(same);
      theirs++;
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
      created++;
    } else {
      if (result.status !== "unresolved") await save(piece);
      unresolved++;
    }
  }
  // Show plan.left and plan.held on a page: a person decides about them.
  return {
    created,
    updated,
    removed,
    left: plan.left.length,
    deleted: plan.left.filter(({ by }) => by === "deleted").length,
    held: plan.held.length,
    theirs,
    unresolved,
  };
};
export default handler;
```
