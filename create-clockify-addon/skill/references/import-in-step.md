# Import from outside and keep in step

Use this when Clockify follows a source that changes, such as a calendar: events move, become shorter or longer, repeat and disappear. A file that a person imports once needs only a preview and a job (`examples/csv-time-import`).

Give each imported piece a key that stays the same in every read of the source: the event's own ID, the original start of the occurrence and the day. All occurrences of a series share the event ID, so the ID alone merges them. In an iCal file the original start is `RECURRENCE-ID`, or `DTSTART` for an occurrence that nobody moved. An event of several days is one piece for each day. Do not match by day or by row number: an event that moves by a day is then booked twice.

Store for each piece the entry ID and a fingerprint of what the add-on wrote. `planImport` from `@apet97/clockify-addon-sdk/define` compares the source, the stored pieces and the entries that Clockify has now:

| What happened                                                  | The plan                                                                                         |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| The source has a new piece, or an event covers one more day    | `create`                                                                                         |
| The piece moved inside its day, or its title or length changed | `update` of the same entry                                                                       |
| The event moved to another day                                 | `create` on the new day and `remove` on the old day                                              |
| The event became shorter and lost a day, or the source lost it | `remove`                                                                                         |
| A person changed the entry in Clockify                         | `left`, by `changed`. Their version wins, also when the source changes or loses the piece later. |
| A person deleted the entry in Clockify                         | `left`, by `deleted`. Keep the stored row, or the next run creates the entry again.              |
| A stored piece is outside the days that you read               | Nothing. The source was not read there.                                                          |
| Two pieces have the same key                                   | It throws. The key lacks the original start or the day.                                          |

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
        "CREATE TABLE imported_pieces (workspace_id TEXT NOT NULL, piece_key TEXT NOT NULL, piece_day TEXT NOT NULL, entry_id TEXT NOT NULL, written TEXT NOT NULL, PRIMARY KEY (workspace_id, piece_key))"
      ]
    }
  ]
}
```

The job below keeps the next two weeks of one person in step. It reads the calendar from `ctx.storage`; put your own read there. It checks each entry again right before it changes or deletes it. A run that stopped after a create finds the entry by its content and takes it over.

```ts
import {
  currentRecord,
  dayWindow,
  planImport,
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
  /** The start that the series gave this occurrence. It stays when a person moves the occurrence. */
  originalStart: string;
  title: string;
  start: string;
  end: string;
}
interface Calendar {
  userId: string;
  timeZone: string;
  occurrences: Occurrence[];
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

/** One piece for each local day of an occurrence, cut at the local midnights. */
function pieces(event: Occurrence, timeZone: string) {
  const found = [];
  for (let from = event.start; Date.parse(from) < Date.parse(event.end);) {
    const day = dayIn(Date.parse(from), timeZone);
    const midnight = dayWindow(day, day, timeZone).end;
    const end =
      Date.parse(midnight) < Date.parse(event.end) ? midnight : event.end;
    found.push({
      key: JSON.stringify([event.uid, event.originalStart, day]),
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
  const { userId, timeZone } = calendar;
  const from = dayIn(ctx.now(), timeZone);
  const to = dayIn(ctx.now() + DAYS_AHEAD * DAY_MS, timeZone);

  const current = new Map<string, Entry>();
  const window = dayWindow(from, to, timeZone);
  for await (const entry of timeEntriesIn(ctx.clockify, window, {
    userId,
    types: "all",
  })) {
    const { start, end } = entry.timeInterval;
    if (start && end)
      current.set(entry.id, {
        start,
        end,
        description: entry.description ?? "",
      });
  }
  const [rows = []] = await ctx.fencedAtomic([
    sql(
      "SELECT piece_key, piece_day, entry_id, written FROM imported_pieces WHERE workspace_id = ?",
      [ctx.workspaceId],
    ),
  ]);
  const stored = rows.map((row) => ({
    key: sqlText(row.piece_key, "piece_key"),
    day: sqlText(row.piece_day, "piece_day"),
    entryId: sqlText(row.entry_id, "entry_id"),
    written: sqlText(row.written, "written"),
  }));
  const plan = planImport({
    window: { from, to },
    source: calendar.occurrences
      .flatMap((event) => pieces(event, timeZone))
      .filter(({ day }) => day >= from && day <= to),
    stored,
    current,
    fingerprint,
  });

  const save = (
    piece: { key: string; day: string; entry: Entry },
    entryId: string,
  ) =>
    ctx.fencedAtomic([
      sql(
        "INSERT INTO imported_pieces (workspace_id, piece_key, piece_day, entry_id, written) VALUES (?, ?, ?, ?, ?) ON CONFLICT (workspace_id, piece_key) DO UPDATE SET entry_id = excluded.entry_id, written = excluded.written",
        [
          ctx.workspaceId,
          piece.key,
          piece.day,
          entryId,
          fingerprint(piece.entry),
        ],
      ),
    ]);
  /** The entry as it is right before a write, or undefined when it is no longer what this job read. */
  const unchanged = async (entryId: string) => {
    const now = await currentRecord(() =>
      ctx.clockify.timeEntries.get({ timeEntryId: entryId }),
    );
    const { start, end } = now?.timeInterval ?? {};
    const read = current.get(entryId);
    if (!now || !read || !start || !end) return undefined;
    const same =
      fingerprint({ start, end, description: now.description ?? "" }) ===
      fingerprint(read);
    return same ? now : undefined;
  };

  let unresolved = 0;
  const linked = new Set(stored.map(({ entryId }) => entryId));
  for (const piece of plan.create) {
    // An earlier run can have stopped, or lost the answer, after Clockify made the entry. Take that entry.
    const made = [...current].find(
      ([id, entry]) =>
        !linked.has(id) && fingerprint(entry) === fingerprint(piece.entry),
    )?.[0];
    let entryId = made;
    if (!entryId) {
      const result = await writeOnce(() =>
        ctx.clockify.timeEntries.createForUser({ userId, ...piece.entry }),
      );
      if (result.status === "applied") entryId = result.value.id;
    }
    if (entryId) {
      linked.add(entryId);
      await save(piece, entryId);
    } else unresolved++;
  }
  for (const piece of plan.update) {
    const now = await unchanged(piece.entryId);
    if (!now) continue;
    const result = await writeOnce(() =>
      ctx.clockify.timeEntries.update({
        timeEntryId: piece.entryId,
        body: timeEntryUpdate.body(now, piece.entry),
      }),
    );
    if (result.status === "applied") await save(piece, piece.entryId);
    else unresolved++;
  }
  for (const { key, entryId } of plan.remove) {
    if (!(await unchanged(entryId))) continue;
    const result = await writeOnce(
      () => ctx.clockify.timeEntries.delete({ timeEntryId: entryId }),
      { extractId: false },
    );
    if (result.status === "applied")
      await ctx.fencedAtomic([
        sql(
          "DELETE FROM imported_pieces WHERE workspace_id = ? AND piece_key = ?",
          [ctx.workspaceId, key],
        ),
      ]);
    else unresolved++;
  }
  // Show plan.left on a page: the entries that a person changed or deleted, which this job leaves alone.
  return {
    created: plan.create.length,
    updated: plan.update.length,
    removed: plan.remove.length,
    left: plan.left.length,
    unresolved,
  };
};
export default handler;
```

Test it with a second run that changes nothing, a moved event, an event that lost a day, two occurrences of a series on one day, an entry that a person changed, and one that a person deleted.
