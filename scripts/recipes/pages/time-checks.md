# What the check of times rejects, and how to read a report

## Entry lists

`create-clockify-addon --check`, a part of `npm run verify`, reports `E_RAW_TIME_WINDOW` for each direct `timeEntries.listForUser` call in `src`, with its file and line. Clockify reads the `start` and `end` of that call as wall-clock time in the zone of the caller (for the token of an add-on, the user who installed it). So the rows shift by the offset of that zone. `timeEntriesIn` asks for 14 hours more on each side and keeps the entries that start in the period.

These pass:

- a call through `timeEntriesIn`; the operation still counts as used
- `entriesStartingIn` or `entriesInPeriod` from `@apet97/clockify115-sdk/dates`, which give entries of every type and running timers
- a call whose request is an object literal without `start` and `end`, such as `listAll(ctx.clockify.timeEntries.listForUser, { userId })`
- a call with `// raw-time-window: <reason>` on the line above it; the check prints the reason for the reviewer

A direct call reads only the first page (`E_FIRST_PAGE`), so give the operation to `listAll`.

## Hours of a day

Do not add hours to the start of a day. On the day of a clock change the result is another clock hour: 09:00 in New York on 1 November 2026 is 14:00 UTC, and the start of the day plus nine hours is 13:00 UTC. Use `clockHourIn(day, 9, timeZone)`. For a number of days, take the start of the later day.

The check reports the sum as `E_RAW_DAY_HOUR`. It also reports a length taken off a day start or end, and `setUTCDate` or `setUTCHours` on one. It follows variables and functions of the project, but not a function parameter, a loop variable or an array element. The difference of two times passes. For elapsed time, write `// raw-day-hour: <reason>` on the line above it.

## Money in a detailed report

Read the money of a row with `detailedAmount(row, "EARNED", "EARNED")` from `@apet97/clockify115-sdk/reports`. Clockify rounds the `amount` of a row to a whole minor unit, but not the parts of its total, so a sum of `amount` differs from the total. The check reports such a read as `E_ROUNDED_AMOUNT`. To show one row as Clockify shows it, write `// rounded-amount: <reason>` on the line above it.

## The ID of a report row

Clockify sends the ID of a group or a row as `_id`. The types have `id` too, so `group.id` compiles and is always `undefined`: an add-on that looks up clients by it finds none and says nothing. Write `String(group._id ?? "")` for a group of a summary report, where an empty text is the group without a client, project or task, and `detailedRowId(row)` from `@apet97/clockify115-sdk/reports` for a row of a detailed or expense report. The check reports `id` as `E_REPORT_ROW_ID`.

## The period of a report

A report reads `dateRangeStart` and `dateRangeEnd` as wall-clock time in the `timeZone` of the request. Send `period.from` at `T00:00:00.000Z` and `period.through` at `T23:59:59.999Z` with `timeZone: period.timeZone`, as `reportQuery(ws, period)` does for a scoped client.
