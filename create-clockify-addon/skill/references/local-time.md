# Read time in the user's day, week or month

Clockify shows each user their days in their own time zone and starts their week on the day set in their profile. A total for a day, a week or a month must use the same days, or it counts the evening before or misses the last hours. `@apet97/clockify115-sdk/dates` has the pieces.

| Helper | What it gives |
| --- | --- |
| `localPeriod(day, { timeZone, period, weekStart })` | The local `day`, `week` or `month` that contains `day` (YYYY-MM-DD) as `{ from, through, timeZone, start, end }`: the first and last local day, and the UTC instants of the first day's start and of the next day's start. A week starts on `weekStart` (default `MONDAY`), so a date on that day starts its own week. |
| `dayIn(instant, timeZone)` | The local day of an instant, such as today: `dayIn(ctx.now(), timeZone)`. |
| `parseTime(text, timeZone)` | The instant of a date and time that a person or a file wrote, such as `2026-12-05 09:00`, as `{ time, skipped }`. |
| `timeEntriesIn(ctx.clockify, period, { userId, types })` | Each time entry of the user that starts in the period, or of every user without `userId`: 300 users take about 8 seconds. It needs `timeEntries.listForUser` in `uses`, and `users.list` for every user. It skips running timers unless you pass `running: true`, which adds those that started in the period. An entry that began earlier is not among them, also when it ended in the period. |
| `listAll(ctx.clockify.timeEntries.listInProgress)` | Every timer that runs now, for all users at once, also one that started weeks ago. |
| `clockHourIn(day, hour, timeZone)` | The instant when a clock in the zone shows `hour` on `day`: 9 is 09:00 and 9.5 is 09:30. |
| `viewerCalendar(ctx.clockify, ctx.claims)` | The viewer's `{ timeZone, weekStart }`. It needs `users.getCurrentUser` in `uses`, and throws when Clockify does not give the profile. |
| `hoursToMilliseconds(hours)` | A limit in hours as whole milliseconds, to compare with `entryMilliseconds(entry)`. |
| `workedDays(entries, timeZone)` and `workShifts(entries, { longestPause })` | The time worked on each local day, and the shifts with the rest before each. |
| `stopTimer(ctx.clockify, entry, { end })` | Stops one running timer. See `stop-timer.md`. |

The first two come from `@apet97/clockify115-sdk/dates`, the others from `@apet97/clockify-addon-sdk/define`.

## Whose day it is

In a page, a view or an action, `viewerCalendar` gives the time zone and the first day of the week of the viewer. `ctx.timeZone` and `ctx.days(from, to)` hold the zone of the viewer's token, and UTC when the token names none. The one token that was recorded, of a workspace owner, names none. `npm run spec:check` refuses both when the spec records `viewer` for `period.timeZone`. So `viewerCalendar` then asks the profile, and it gets the week start there too, because no token has it. When Clockify does not give the profile, `viewerCalendar` throws, as every read does: a page asks the person to try again, and an action writes nothing for the wrong days. A page that shows something rather than nothing passes `{ assumeUtc: true }` as the third argument. UTC and Monday then stand in for what nobody told, and `assumed` is true: say so on the page, and never write from such a calendar. Write the time zone beside the figures. Use a zone the request names instead when it names one. In a job or webhook handler there is no viewer, so read the user's `settings` from `users.list`.

For people in several zones, read each person with a window of their own: `timeEntriesIn(ctx.clockify, localPeriod(day, { timeZone: user.settings.timeZone }), { userId: user.id, types })`. One read for all of them needs a window that is a day longer on each side, and `dayIn(start, timeZone)` then gives each entry its day. Such a window can be in UTC. Write `// wide-window: <reason>` above it, because `npm run spec:check` refuses a zone that the decision does not name.

```json
{
  "components": {
    "week": {
      "type": "sidebar",
      "views": {
        "total": {
          "path": "/api/week",
          "uses": ["users.getCurrentUser", "timeEntries.listForUser"]
        },
        "rest": {
          "path": "/api/rest",
          "query": {
            "from": "date",
            "to": "date"
          },
          "uses": ["users.getCurrentUser", "timeEntries.listForUser"]
        }
      }
    }
  }
}
```

```ts
import {
  entryMilliseconds,
  json,
  timeEntriesIn,
  viewerCalendar,
} from "@apet97/clockify-addon-sdk/define";
import { dayIn, localPeriod } from "@apet97/clockify115-sdk/dates";
import type { ViewHandler } from "../generated/handlers.js";

const handler: ViewHandler<"components.week.views.total"> = async (ctx) => {
  // The viewer's own time zone and week start, as Clockify shows them their days.
  const { timeZone, weekStart } = await viewerCalendar(
    ctx.clockify,
    ctx.claims,
  );
  const day = ctx.request.query?.get("date") ?? dayIn(ctx.now(), timeZone);
  let week;
  try {
    week = localPeriod(day, { timeZone, period: "week", weekStart });
  } catch {
    return json({ message: "Send date as YYYY-MM-DD." }, 400);
  }
  let milliseconds = 0;
  for await (const entry of timeEntriesIn(ctx.clockify, week, {
    userId: ctx.userId,
    // Working time only: a break, a holiday and time off are entries too.
    types: ["REGULAR"],
  }))
    milliseconds += entryMilliseconds(entry);
  return json({
    from: week.from,
    through: week.through,
    seconds: milliseconds / 1000,
    // Show the zone beside the total.
    timeZone,
  });
};
export default handler;
```

## Which entries count

Clockify has four types of time entry: `REGULAR`, `BREAK`, `HOLIDAY` and `TIME_OFF`. All are in the same list, so a total of all counts breaks and days off as work. `timeEntriesIn` asks for `types`: `["REGULAR"]` is working time, a list names several, and `"all"` is every entry. The decision `period.entryTypes` in the spec holds the answer of the requester, and `npm run spec:check` compares it with the code. In a webhook handler, look at the `type` of the entry that you read, and in a detailed report at the `type` of each row: a break is a row too.

## The week of a timesheet

An approval request covers a week of the person who submits it: seven days from midnight to midnight in that person's time zone, from the first day of the week in that person's own profile (measured). The week start of the workspace and of the viewer do not count. Read it with `memberProfiles.get({ userId })`, one request for each person, because `users.list` says `MONDAY` for everybody. `localPeriod(day, { timeZone, period: "week", weekStart })` is then the week that contains the day, and the day before its `from` lies in the last full week. Some profiles name no week start. No recording shows which week Clockify takes for them, and `examples/approval-nudges` takes the one of the workspace: its `src/lib/days.ts` has the last full week as a function, and its tests have the recorded weeks.

## A limit in hours

A setting can hold 8.2 hours, and `8.2 * 3_600_000` is 29519999.999999996. An entry of exactly 8 h 12 min then looks too long. Compare `entryMilliseconds(entry)` with `hoursToMilliseconds(limit)`. `npm run verify` rejects the product with `E_HOURS_FRACTION`. When the other side is in seconds, write `Math.round(limit * 3600)`. A `// hours-fraction: <reason>` comment above the line accepts a number that is always whole or is no number of hours.

## A time that a person or a file wrote

`Date.parse` reads 30 February as 2 March, and a text without an offset in the zone of the server. `parseTime` answers `undefined` for a time that does not exist, and reads a text without an offset in the zone that you give: for the time of a user, `settings.timeZone` from `users.list`. When a clock change skips the time, `skipped` is true. Leave out such a row of a file and name it, as `examples/csv-time-import` does.

To test it, give the emulator the zone and entries near local midnights: `emulateAddon({ manifest, timeZone: "America/New_York", seed: { entries } })`, and set `settings.weekStart` of the user in `emulator.state.users`. The emulator reads list bounds in the caller's time zone as Clockify does, so a handler that sends the period's own instants gets the shifted rows there too. `timeZone` sets the zone of the user who installs the add-on.

For a shift over midnight, or the rest between two shifts, read `work-shifts.md`. When `npm run verify` reports `E_RAW_TIME_WINDOW`, `E_RAW_DAY_HOUR` or `E_ROUNDED_AMOUNT`, or when the add-on reads a report, read `time-checks.md`.
