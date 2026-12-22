# Import from outside, keep in step, and undo

Use this when Clockify follows a source that changes, such as a calendar. Events in it move, change length, repeat and disappear. A file that a person imports once needs only a preview and a job (`examples/csv-time-import`). `parseCsv` from `@apet97/clockify-addon-sdk/define` reads the rows of a CSV file, and `parseTime` reads its [dates and times](local-time.md#a-time-that-a-person-or-a-file-wrote).

Give each event an `occurrence`. It must stay the same in every read of the source, also after the event moves:

- For an event that does not repeat, take its ID alone. Its start changes when it moves.
- For an occurrence of a series, take the event ID and the original start, because all occurrences share the ID. In an iCal file, the original start is `RECURRENCE-ID`, or the start that the rule gives for an occurrence that nobody moved.
- An event of several days is one piece for each day.
- Do not match by day or by row number. An event that moves by one day is then booked twice.

For each piece, store the occurrence, the day, the entry ID and a fingerprint of what the add-on wrote. `planImport` from `@apet97/clockify-addon-sdk/define` compares the source, the stored pieces and the current Clockify entries:

| What happened                                                                 | The plan                                                                                                     |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| The source has a new piece, or an event covers one more day                   | `create`                                                                                                     |
| The piece moved inside its day, or its title or length changed                | `update` of the same entry                                                                                   |
| The event moved to another day                                                | `create` on the new day and `remove` on the old day                                                          |
| The event lost a day, or the source lost the piece                            | `remove`                                                                                                     |
| A person changed the entry in Clockify                                        | `left`, by `changed`. The version of the person wins, also when the source changes or loses the piece later. |
| A person deleted the entry in Clockify                                        | `left`, by `deleted`. Keep the stored row, or the next run creates the entry again.                          |
| The event moved to another day, and a person changed or deleted the old entry | `held` for the new day, `left` for the old one. A second entry would book the event twice.                   |
| The event moved to another day, and the old day is before the window          | `held` for the new day. The old entry stays.                                                                 |
| A stored piece is outside the window                                          | Nothing.                                                                                                     |
| An event has two pieces on one day                                            | It throws. The occurrence lacks the original start.                                                          |

```json
{
  "jobs": {
    "sync": {
      "every": "hour",
      "uses": [
        "timeEntries.listForUser",
        "timeEntries.get",
        "timeEntries.createForUser",
        "timeEntries.update",
        "timeEntries.delete"
      ]
    }
  },
  "migrations": [
    {
      "version": 1,
      "statements": [
        "CREATE TABLE imported_pieces (workspace_id TEXT NOT NULL, occurrence TEXT NOT NULL, piece_day TEXT NOT NULL, entry_id TEXT, written TEXT NOT NULL, PRIMARY KEY (workspace_id, occurrence, piece_day))"
      ]
    }
  ]
}
```

The job below keeps the next two weeks of one person in step. It reads the calendar from `ctx.storage`: put your own read there. The list of the days does not show an entry that a person moved to a later day, so the job reads each stored entry that the list lacks by its ID. It counts as deleted only when Clockify does not find it. Before each send of a change or a delete, the job reads the entry again (`read` of `writeOnce`). Before each create, it stores a row, so a run that stopped after a create finds its own entry again. An equal entry without such a row belongs to the person: the job adds no second one, and never changes or deletes theirs. Show `left` and `held` on a page, because a person must decide about them.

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

const DAY_MS = 86_400_000;
const DAYS_AHEAD = 13;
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
  /** The entry as Clockify has it now, or undefined when Clockify does not find it. Another failure is thrown. */
  const find = (entryId: string) =>
    recordOrGone(() => ctx.clockify.timeEntries.get({ timeEntryId: entryId }));
  /** Store a piece. Without an entry ID it says that this job is about to create the entry. */
  const save = (
    piece: { occurrence: string; day: string; entry: Entry },
    entryId: string | null,
  ) =>
    ctx.fencedAtomic([
      sql(
        "INSERT INTO imported_pieces (workspace_id, occurrence, piece_day, entry_id, written) VALUES (?, ?, ?, ?, ?) ON CONFLICT (workspace_id, occurrence, piece_day) DO UPDATE SET entry_id = excluded.entry_id, written = excluded.written",
        [
          ctx.workspaceId,
          piece.occurrence,
          piece.day,
          entryId,
          fingerprint(piece.entry),
        ],
      ),
    ]);
  const forget = (piece: { occurrence: string; day: string }) =>
    ctx.fencedAtomic([
      sql(
        "DELETE FROM imported_pieces WHERE workspace_id = ? AND occurrence = ? AND piece_day = ?",
        [ctx.workspaceId, piece.occurrence, piece.day],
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
    const [entryId, entry] = equalTo(piece.written) ?? [];
    if (entryId && entry) {
      linked.add(entryId);
      await save({ ...piece, entry }, entryId);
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
  for (const piece of plan.create) {
    const [same] = equalTo(fingerprint(piece.entry)) ?? [];
    if (same) {
      // The person made this entry. Add no second one, and store nothing: this job must never change or delete it.
      linked.add(same);
      theirs++;
      continue;
    }
    await save(piece, null);
    const result = await writeOnce(() =>
      ctx.clockify.timeEntries.createForUser({ userId, ...piece.entry }),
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
  for (const piece of plan.update) {
    const result = await writeOnce(
      (now) =>
        ctx.clockify.timeEntries.update({
          timeEntryId: piece.entryId,
          body: timeEntryUpdate.body(now, piece.entry),
        }),
      { read: () => unchanged(piece.entryId) },
    );
    if (result.status === "applied") await save(piece, piece.entryId);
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
  // Show plan.left and plan.held on a page: the entries that a person changed or deleted, and the events that moved
  // away from such an entry or from a past day. This job leaves both to the person.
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

## Undo the import

An add-on undoes only its own change. The stored pieces say which entries it made, and `written` says what it wrote. An undo is therefore the same plan with an empty source, for all days that have a stored piece:

| The entry now                                     | The undo                                                                                                        |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| It is as the add-on wrote it                      | `remove`: delete the entry, then its row.                                                                       |
| A person changed it, or moved it to any other day | `left`, by `changed`. The entry stays with all its fields. Name it on the page, so that a person can delete it. |
| A person deleted it                               | `left`, by `deleted`. Nothing to do.                                                                            |
| No stored piece has it                            | The add-on did not make it. Do not touch it, also when it looks equal.                                          |

Do not delete by description, tag or time: a person can have an equal entry. Do not undo from a list that the page sends: read the stored pieces.

Run the undo in the job that imports. A second job could delete while the import still creates. In the job above, an action for admins stores `undone: true` with the calendar and starts the job. Keep the rows in `left`. When a person takes the import up again without `undone`, the job then creates the removed entries again, and leaves alone what the person changed or deleted.

Test these cases:

- a second run, which changes nothing
- a moved event
- an event that lost a day
- two occurrences of a series on one day
- an entry that a person changed, and then a move of its event
- an entry that a person deleted, and then a move of its event
- an equal entry that a person made first
- an undo with an entry that a person changed, one that a person moved outside the days of the import, one that a person deleted and one that a person made
- an undo of a past day, and the import after an undo
