# The job that keeps an import in step

Read `import-in-step.md` first: it has the spec and the rules. This job keeps the next two weeks of one person in step. It reads the calendar from `ctx.storage`: put your own read of the source there.

```ts
import {
  dayWindow,
  planImport,
  recordOrGone,
  timeEntriesIn,
  writeOnce,
} from "@apet97/clockify-addon-sdk/define";
import { sql, sqlText } from "@apet97/clockify-addon-sdk/stores/sql";
import { dayIn } from "@apet97/clockify115-sdk/dates";
import { timeEntryUpdate } from "@apet97/clockify115-sdk/updates";
import type { JobHandler } from "../generated/handlers.js";

/** One occurrence in the calendar, with instants in UTC. */
interface Occurrence {
  /** The event's own ID in the calendar. All occurrences of a series share it. */
  uid: string;
  /** Only for an event that repeats: the start that the series gave this occurrence. It stays when the occurrence moves. */
  originalStart?: string;
  title: string;
  start: string;
  end: string;
}
interface Calendar {
  userId: string;
  timeZone: string;
  occurrences: Occurrence[];
  /** An admin undid the import. The job then takes back its own entries, and creates none until this is gone. */
  undone?: boolean;
}
interface Entry {
  start: string;
  end: string;
  description: string;
}
interface Place {
  occurrence: string;
  day: string;
}

const DAY_MS = 86_400_000;
const DAYS_AHEAD = 13;
/** The series of an occurrence, or null for an event that does not repeat. */
const seriesOf = (occurrence: string) => {
  const [uid, start] = JSON.parse(occurrence) as [string, string | null];
  return start && uid;
};
const fingerprint = ({ start, end, description }: Entry) =>
  JSON.stringify([Date.parse(start), Date.parse(end), description]);

/** What this job compares. A running timer has no end, so it is never equal to an entry that the job wrote. */
const contentOf = ({
  timeInterval: { start, end },
  description,
}: {
  timeInterval: { start?: string | null; end?: string | null };
  description?: string | null;
}): Entry => ({
  start: start ?? "",
  end: end ?? "",
  description: description ?? "",
});

/** Clockify keeps whole seconds. A fraction would look like a change by the person in the next run. */
const wholeSecond = (instant: string) =>
  new Date(Math.floor(Date.parse(instant) / 1000) * 1000).toISOString();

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
      entry: { start: from, end, description: event.title },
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
  const [rows = []] = await ctx.fencedAtomic([
    sql(
      "SELECT occurrence, piece_day, entry_id, written FROM imported_pieces WHERE workspace_id = ? ORDER BY piece_day",
      [ctx.workspaceId],
    ),
  ]);
  const today = dayIn(ctx.now(), timeZone);
  let from = today;
  let to = dayIn(ctx.now() + DAYS_AHEAD * DAY_MS, timeZone);
  if (undone) {
    // An undo covers every day that has a stored piece, the past ones too.
    from = sqlText(rows.at(0)?.piece_day ?? today, "piece_day");
    to = sqlText(rows.at(-1)?.piece_day ?? today, "piece_day");
  }

  const current = new Map<string, Entry>();
  // A row without an entry ID is a create whose answer never came. Read its day too, also when that day is over.
  const days = rows
    .filter((row) => row.entry_id === null)
    .map((row) => sqlText(row.piece_day, "piece_day"));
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
  const without = ({ occurrence, day }: Place) =>
    sql(
      "DELETE FROM imported_pieces WHERE workspace_id = ? AND occurrence = ? AND piece_day = ?",
      [ctx.workspaceId, occurrence, day],
    );
  const forget = (piece: Place) => ctx.fencedAtomic([without(piece)]);
  /** Store a piece, in place of the one before its move. No entry ID: this job is about to create the entry. */
  const save = (
    piece: Place & { written: string },
    entryId: string | null,
    was?: Place,
  ) =>
    ctx.fencedAtomic([
      ...(was ? [without(was)] : []),
      sql(
        "INSERT INTO imported_pieces (workspace_id, occurrence, piece_day, entry_id, written) VALUES (?, ?, ?, ?, ?) ON CONFLICT (workspace_id, occurrence, piece_day) DO UPDATE SET entry_id = excluded.entry_id, written = excluded.written",
        [ctx.workspaceId, piece.occurrence, piece.day, entryId, piece.written],
      ),
    ]);

  const linked = new Set(rows.map((row) => row.entry_id));
  /** An entry with this content that no stored piece has. */
  const equalTo = (text: string) =>
    [...current].find(
      ([id, entry]) => !linked.has(id) && fingerprint(entry) === text,
    );
  const stored = [];
  for (const row of rows) {
    const piece = {
      occurrence: sqlText(row.occurrence, "occurrence"),
      day: sqlText(row.piece_day, "piece_day"),
      written: sqlText(row.written, "written"),
    };
    if (row.entry_id !== null) {
      stored.push({ ...piece, entryId: sqlText(row.entry_id, "entry_id") });
      continue;
    }
    // An earlier run was about to create this entry, and then it stopped or lost the answer. No equal entry was there
    // before, so an equal one now is its own.
    const [entryId] = equalTo(piece.written) ?? [];
    if (entryId) {
      linked.add(entryId);
      await save(piece, entryId);
      stored.push({ ...piece, entryId });
    } else await forget(piece);
  }
  // The list lacks an entry that a person moved to a day outside it, or whose timer runs again. Only an entry that
  // Clockify does not find was deleted.
  for (const { day, entryId } of stored) {
    if (day < from || day > to || current.has(entryId)) continue;
    const entry = await find(entryId);
    if (entry) current.set(entryId, contentOf(entry));
  }
  const plan = planImport({
    window: { from, to },
    // Every day of each event, also the days before the window: they show whether an event moved. An undo wants none.
    source: undone
      ? []
      : calendar.occurrences.flatMap((event) => pieces(event, timeZone)),
    stored,
    current,
    fingerprint,
    seriesOf,
  });

  /** The entry as it is right before a write, or undefined when it is no longer what this job read. */
  const unchanged = async (entryId: string) => {
    const now = await find(entryId);
    const read = current.get(entryId);
    if (!now || !read) return undefined;
    return fingerprint(contentOf(now)) === fingerprint(read) ? now : undefined;
  };

  let created = 0;
  let theirs = 0;
  let unresolved = 0;
  for (const { moved, entryId, written, ...was } of plan.left)
    // The person keeps their version. Store the row at the new place, or the next run books the event again.
    if (moved) await save({ ...moved, written }, entryId, was);
  for (const { entry, entryId, was, ...place } of plan.update) {
    const result = await writeOnce(
      (now) =>
        ctx.clockify.timeEntries.update({
          timeEntryId: entryId,
          body: timeEntryUpdate.body(now, entry),
        }),
      { read: () => unchanged(entryId) },
    );
    if (result.status === "applied")
      await save({ ...place, written: fingerprint(entry) }, entryId, was);
    else if (result.status !== "not-needed") unresolved++;
  }
  for (const piece of plan.remove) {
    const result = await writeOnce(
      () => ctx.clockify.timeEntries.delete({ timeEntryId: piece.entryId }),
      { read: () => unchanged(piece.entryId), extractId: false },
    );
    if (result.status === "not-needed") continue;
    if (result.status === "applied") await forget(piece);
    else unresolved++;
  }
  for (const { entry, ...place } of plan.create) {
    const piece = { ...place, written: fingerprint(entry) };
    const [same] = equalTo(piece.written) ?? [];
    if (same) {
      // The person made this entry. Add no second one, and store nothing: this job must never change or delete it.
      linked.add(same);
      theirs++;
      continue;
    }
    await save(piece, null);
    const result = await writeOnce(() =>
      ctx.clockify.timeEntries.createForUser({ userId, ...entry }),
    );
    if (result.status === "applied") {
      await save(piece, result.value.id);
      created++;
    } else {
      // An unresolved create can have made the entry, so its row stays for the next run.
      if (result.status !== "unresolved") await forget(piece);
      unresolved++;
    }
  }
  // Show plan.left and plan.held on a page: a person decides about them.
  return {
    created,
    updated: plan.update.length,
    removed: plan.remove.length,
    left: plan.left.length,
    deleted: plan.left.filter(({ by }) => by === "deleted").length,
    held: plan.held.length,
    theirs,
    unresolved,
  };
};
export default handler;
```
