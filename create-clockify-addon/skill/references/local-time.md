# Read time in the user's day, week or month

Use this for a total or a list of a day, a week or a month. Clockify shows each user their days in their own time zone and starts their week on the day in their profile. Use the same days. Other days count the evening before or miss the last hours.

```json
{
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

const handler: ViewHandler<"views.total"> = async (ctx) => {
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

## Rules

- Read entries with `timeEntriesIn`. Do not send the `start` and `end` of a period to `timeEntries.listForUser`: Clockify reads them as wall-clock time, and the rows shift. `npm run verify` rejects the call.
- Do not build days with `new Date(day)`, `getDay()` or `setHours()`: they use the zone of the server. Do not assume that a week starts on Monday or that a day has 24 hours.
- An entry belongs to the day of its start.
- Say which entry types count. Clockify has `REGULAR`, `BREAK`, `HOLIDAY` and `TIME_OFF`, all in one list, so a total of all counts breaks and days off as work. In `types`, `["REGULAR"]` is working time, a list names several, and `"all"` is every entry. `npm run spec:check` compares the code with the decision `period.entryTypes`. In a webhook handler, look at the `type` of the entry. In a detailed report, look at the `type` of each row: a break is a row too.
- Compare a limit in hours as `entryMilliseconds(entry)` with `hoursToMilliseconds(limit)`. `8.2 * 3_600_000` is 29519999.999999996, so an entry of exactly 8 h 12 min looks too long. `npm run verify` rejects the product (`E_HOURS_FRACTION`). Against seconds, write `Math.round(limit * 3600)`. A `// hours-fraction: <reason>` comment above the line accepts a number that is always whole, or is not a number of hours.

## Whose day it is

- In a page, view or action, use `viewerCalendar`. It gives the zone of the viewer's token, or else of the profile, and the week start of the profile, because no token has it. `ctx.timeZone` and `ctx.days(from, to)` hold only the zone of the token, and UTC when the token names none. The one recorded token, of a workspace owner, names none. So `npm run spec:check` refuses both when the spec records `viewer` for `period.timeZone`.
- When Clockify does not give the profile, `viewerCalendar` throws: a page asks the person to try again, and an action writes nothing. A page that must show something passes `{ assumeUtc: true }` as the third argument. Then UTC and Monday apply and `assumed` is true. Say so on the page, and never write from such a calendar.
- Show the time zone beside the figures. When the request names a zone, use it.
- A job or webhook handler has no viewer. Read the time zone from `settings` of the user in `users.list`, and the week start as the next section says.
- For people in several zones, read each person with their own window: `timeEntriesIn(ctx.clockify, localPeriod(day, { timeZone: user.settings.timeZone }), { userId: user.id, types })`. One read for all needs a window that is one day longer on each side; `dayIn(start, timeZone)` then gives each entry its day. Such a window can be in UTC: write `// wide-window: <reason>` above it, because `npm run spec:check` refuses a zone that the decision does not name.

## The week of a timesheet

- With the workspace setting `approvalSettings.approvalPeriod` at `WEEKLY`, an approval request covers one week of the person who submits it: seven days from midnight to midnight in that person's time zone, from the first day of the week in that person's profile (measured). The week start of the workspace and of the viewer do not count. For `SEMI_MONTHLY` and `MONTHLY` too, `approvalPeriod(day, { timeZone, weekStart }, period)` from `@apet97/clockify115-sdk/dates` gives the days.
- Read the week start with `memberProfiles.get({ userId })`, one request for each person. `users.list` says `MONDAY` for everybody.
- `localPeriod(day, { timeZone, period: "week", weekStart })` is the week that contains the day. The day before its `from` lies in the last full week.
- Some profiles name no week start, and no recording shows which week Clockify takes for them. `examples/approval-nudges` takes the week start of the workspace. Its `src/lib/days.ts` has the last full week as a function, and its tests have the recorded weeks.

## Helpers

| Helper | What it gives |
| --- | --- |
| `localPeriod(day, { timeZone, period, weekStart })` | The local `day`, `week` or `month` that contains `day` (YYYY-MM-DD) as `{ from, through, timeZone, start, end }`: the first and last local day, and the UTC instants of the start of the first day and of the day after the last. `weekStart` is `MONDAY` by default. |
| `dayIn(instant, timeZone)` | The local day of an instant. Today is `dayIn(ctx.now(), timeZone)`. |
| `parseTime(text, timeZone)` | The instant of a date and time such as `2026-12-05 09:00`, as `{ time, skipped }`. |
| `timeEntriesIn(ctx.clockify, period, { userId, types })` | Each entry that starts in the period, of one user, or of every user without `userId`: 300 users take about 8 seconds. That is right for a job. For a page about everybody read one detailed report, as `node_modules/create-clockify-addon/shapes/team-report/src/lib/report.ts` does. `timeEntriesIn` needs `timeEntries.listForUser` in `uses`, and `users.list` for every user. It skips running timers unless you pass `running: true`. It does not give an entry that started earlier, also when it ended in the period or still runs. |
| `listAll(ctx.clockify.timeEntries.listInProgress)` | Every timer that runs now, for all users, also one that started weeks ago. An add-on that counts timers needs it beside `running: true`: `npm run verify` rejects `running: true` alone (`E_OLDER_TIMERS`). |
| `clockHourIn(day, hour, timeZone)` | The instant, as ISO text, when a clock in the zone shows `hour` on `day`: 9 is 09:00 and 9.5 is 09:30. |
| `viewerCalendar(ctx.clockify, ctx.claims)` | The `{ timeZone, weekStart }` of the viewer. It needs `users.getCurrentUser` in `uses`. |
| `hoursToMilliseconds(hours)` | A limit in hours as whole milliseconds. |
| `workedDays(entries, timeZone)` and `workShifts(entries, { longestPause })` | The time worked on each local day, and the shifts with the rest before each. See `work-shifts.md`. |
| `stopTimer(ctx.clockify, entry, { end })` | Stops one running timer. See `stop-timer.md`. |

`localPeriod` and `dayIn` come from `@apet97/clockify115-sdk/dates`, the others from `@apet97/clockify-addon-sdk/define`.

## A time that a person or a file wrote

Use `parseTime`, not `Date.parse`: it reads 30 February as 2 March, and a text without an offset in the zone of the server. `parseTime` answers `undefined` for a time that does not exist. It reads a text without an offset in the zone that you give: for the time of a user, `settings.timeZone` from `users.list`. When a clock change skips the time, `skipped` is true. Leave out such a row of a file and name it, as `examples/csv-time-import` does.

## Test

Give the emulator a zone and entries near local midnight: `emulateAddon({ manifest, timeZone: "America/New_York", seed: { entries } })`. `timeZone` sets the zone of the user who installs the add-on. For `viewerCalendar`, set `settings.weekStart` of the user in `emulator.state.users`. For `memberProfiles.get`, add `{ id: userId, weekStart }` to `emulator.state.memberProfiles`. The emulator reads list bounds as Clockify does, so wrong bounds give shifted rows there too.

For a shift over midnight, or the rest between two shifts, read `work-shifts.md`. When `npm run verify` reports `E_RAW_TIME_WINDOW`, `E_RAW_DAY_HOUR` or `E_ROUNDED_AMOUNT`, or when the add-on reads a report, read `time-checks.md`.
