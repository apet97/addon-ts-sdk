# Import from outside, keep in step, and undo

Use this when Clockify follows a source that changes, such as a calendar: events move, change length, repeat and disappear. A file that a person imports once needs only a preview and a job (`examples/csv-time-import`). `parseCsv` from `@apet97/clockify-addon-sdk/define` reads the rows of a CSV file, and `parseTime` reads its [dates and times](local-time.md#a-time-that-a-person-or-a-file-wrote).

`import-job.md` has the complete tested job. It keeps the next two weeks of one person in step. Its spec:

{{json sync}}

## Rules

Give each event an `occurrence`. It must stay the same in every read of the source, also after the event moves:

- For an event that does not repeat, take its ID alone. Its start changes when it moves.
- For an occurrence of a series, take the event ID and the original start, because all occurrences share the ID. In an iCal file, the original start is `RECURRENCE-ID`, or the start that the rule gives for an occurrence that nobody moved.
- An event of several days is one piece for each day.
- Do not match by day or by row number. An event that moves by one day is then booked twice.
- When a person moves a whole series, or one event and all that follow it, the original starts change. `seriesOf` then says which events belong together. It must give the old and the new events the same series. Some calendars give the later part of a series a new ID: return the old one for it.
- `seriesOf` pairs only the events that you pass. When a person accepts one week at a time, a monthly series can move to a week that is not open. `examples/calendar-import` finds such a move itself, in `src/lib/series.ts`. It also has a private address for each person and a plan that the person accepts.

For each piece, store the occurrence, the day, the entry ID, a fingerprint of what the add-on wrote (`written`) and one of what an open write leaves behind (`sending`). The job does this:

- It reads the source completely or throws: an incomplete read removes entries.
- It reads each stored entry that the list of the days lacks by its ID, because a person can move it to another day. An entry is deleted only when Clockify does not find it.
- Before each write, it stores what the write leaves behind. A run that stops after the write, or loses its answer (`unresolved`), does not know whether Clockify applied it. The next run compares, so that it does not take the add-on's own change for one of the person.
- A person can edit an entry whose create lost its answer. The next run then finds no equal entry, but one with the same start or title on that day. It creates nothing, leaves the event out, and counts it as `unresolved` in each run. The rows with `sending` and without an entry ID name these events: show them on a page. If that entry is other work, the person leaves it and adds the missing one by hand, with the title and times of the event. If it is the changed one, they give it that title and these times again, and the job follows it, or they delete it, and the next run creates it. The job does not recognize an entry whose title and start both changed, or that is on another day: it books that event twice. It can also book one occurrence twice when its series moves as a whole while that occurrence is `unresolved`.
- An equal entry without such a row belongs to the person. The job adds no second one, and never changes or deletes it.
- Before each send of a change or a delete, it reads the entry again (`read` of `writeOnce`).
- Show `left` and `held` on a page: a person must decide about them.

`planImport` from `@apet97/clockify-addon-sdk/define` compares the source, the stored pieces and the current Clockify entries:

| What happened                                                  | The plan                                                                                                               |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| The source has a new piece, or an event covers one more day    | `create`                                                                                                               |
| The piece moved inside its day, or its title or length changed | `update` of the same entry                                                                                             |
| The event, or its whole series, moved to another day or hour   | `update` of the same entry, so it keeps its project and tags. Store the piece in place of `was`.                       |
| The event lost a day, or the source lost the piece             | `remove`                                                                                                               |
| A person changed the entry in Clockify                         | `left`, by `changed`. The version of the person wins, also when the source changes or loses the piece later.           |
| A person deleted the entry in Clockify                         | `left`, by `deleted`. Keep the stored row, or the next run creates the entry again.                                    |
| The event moved, and a person changed or deleted its entry     | `left` with `moved`, the new place. Store the row there and write no entry. A second entry would book the event twice. |
| The event moved here from a day before the window              | `held`. The old entry stays, so write no second one.                                                                   |
| A series lost its only stored event and has one new one        | `left` and `held`, when a person touched the entry: it can be a move or the next event. A later run tells.             |
| A stored piece is outside the window                           | Nothing.                                                                                                               |
| An event has two pieces on one day                             | It throws. The occurrence lacks the original start.                                                                    |

## Undo the import

An add-on undoes only its own change. The stored pieces say which entries it made, and `written` says what it wrote. An undo is the same plan with an empty source, for all days that have a stored piece:

| The entry now                                   | The undo                                                                                                        |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| It is as the add-on wrote it                    | `remove`: delete the entry, then its row.                                                                       |
| A person changed it, or moved it to another day | `left`, by `changed`. The entry stays with all its fields. Name it on the page, so that a person can delete it. |
| A person deleted it                             | `left`, by `deleted`. Nothing to do.                                                                            |
| No stored piece has it                          | The add-on did not make it. Do not touch it, also when it looks equal.                                          |

- Do not delete by description, tag or time: a person can have an equal entry.
- Do not undo from a list that the page sends. Read the stored pieces.
- Run the undo in the job that imports: a second job can delete while the import still creates.
- With the job in `import-job.md`, an action for admins stores `undone: true` with the calendar and starts the job. Keep the rows in `left`. When a person takes the import up again without `undone`, the job creates the removed entries again. It leaves alone what the person changed or deleted.

## Test these cases

- a second run, which changes nothing
- a moved event, whose entry keeps the project that a person gave it
- a whole series that moves to another hour or day, and one event with all that follow it
- an event that lost a day
- two occurrences of a series on one day
- a create, a change and a delete whose answer is lost (`disconnect-after-write` in the emulator), and then another change of the event
- a create whose answer is lost, and then a change of its entry by a person
- an entry that a person changed, and then a move of its event or its series
- an entry that a person deleted, and then a move of its event or its series
- an equal entry that a person made first
- an undo with an entry that a person changed, one that a person moved outside the days of the import, one that a person deleted and one that a person made
- an undo of a past day, and the import after an undo
