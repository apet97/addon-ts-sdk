# Read time in the user's day, week or month

Clockify shows each user their days in their own time zone and starts their week on the day set in their profile. A total for a day, a week or a month must use the same days, or it counts the evening before or misses the last hours. `@apet97/clockify115-sdk/dates` has the pieces.

| Helper                                                                                     | What it gives                                                                                                                                                                                                                                                                                                          |
| ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `localPeriod(day, { timeZone, period, weekStart })`                                        | The local `day`, `week` or `month` that contains `day` (YYYY-MM-DD) as `{ from, through, timeZone, start, end }`: the first and last local day, and the UTC instants of the first day's start and of the next day's start. A week starts on `weekStart` (default `MONDAY`), so a date on that day starts its own week. |
| `dayIn(instant, timeZone)`                                                                 | The local day of an instant, such as today: `dayIn(ctx.now(), timeZone)`.                                                                                                                                                                                                                                              |
| `clockHourIn(day, hour, timeZone)` from `@apet97/clockify-addon-sdk/define`                | The instant when a clock in the zone shows `hour` on `day`: 9 is 09:00 and 9.5 is 09:30.                                                                                                                                                                                                                               |
| `entriesStartingIn(ctx.clockify.timeEntries, userId, period)`                              | Each time entry of the user that starts in the period, running ones too (`timeInterval.end` is null). It needs `timeEntries.listForUser` in `uses`.                                                                                                                                                                    |
| `timeEntriesIn(ctx.clockify, period, { userId })` from `@apet97/clockify-addon-sdk/define` | The same read for one user, or for every user without `userId` (then `users.list` in `uses` too). It skips running timers unless you pass `running: true`.                                                                                                                                                             |

Take the zone and the week start from the user's Clockify profile: in a page, view or action, `ctx.clockify.users.getCurrentUser()` returns the viewer, with `settings.timeZone` and `settings.weekStart`. Use a zone the request names instead when it names one. In a job or webhook handler there is no viewer, so read the user's `settings` from `users.list`.

```json
{
  "components": {
    "week": {
      "type": "sidebar",
      "views": {
        "total": {
          "path": "/api/week",
          "uses": ["users.getCurrentUser", "timeEntries.listForUser"]
        }
      }
    }
  }
}
```

```ts
import { json } from "@apet97/clockify-addon-sdk/define";
import {
  dayIn,
  entriesStartingIn,
  localPeriod,
} from "@apet97/clockify115-sdk/dates";
import type { ViewHandler } from "../generated/handlers.js";

const handler: ViewHandler<"components.week.views.total"> = async (ctx) => {
  // The viewer's own time zone and week start, as Clockify shows them their days.
  const { settings } = await ctx.clockify.users.getCurrentUser();
  if (!settings) throw new Error("Clockify returned no user settings.");
  const { timeZone, weekStart } = settings;
  const day = ctx.request.query?.get("date") ?? dayIn(ctx.now(), timeZone);
  let week;
  try {
    week = localPeriod(day, { timeZone, period: "week", weekStart });
  } catch {
    return json({ message: "Send date as YYYY-MM-DD." }, 400);
  }
  let seconds = 0;
  for await (const entry of entriesStartingIn(
    ctx.clockify.timeEntries,
    ctx.userId,
    week,
  )) {
    const { start, end } = entry.timeInterval;
    if (end) seconds += (Date.parse(end) - Date.parse(start)) / 1000;
  }
  return json({ from: week.from, through: week.through, seconds });
};
export default handler;
```

Do not send a period's own `start` and `end` to `timeEntries.listForUser`: Clockify reads those bounds as wall-clock time in the caller's time zone (for an add-on's own token, the user who installed it), so the rows it returns are shifted by that zone's offset. `entriesStartingIn` asks for 14 hours more on each side and keeps the entries that start in the period. Do not build days with `new Date(day)`, `getDay()` or `setHours()`, which use the server's zone, and do not assume a week starts on Monday or a day lasts 24 hours. An entry belongs to the day its start falls on.

`npm run verify` enforces this. `create-clockify-addon --check` reports `E_RAW_TIME_WINDOW` for each direct `timeEntries.listForUser` call in `src`, with its file and line. A call through `entriesStartingIn` or `timeEntriesIn` passes, and the operation still counts as used. The helpers differ on running timers: `timeEntriesIn` skips them unless you pass `running: true`, and `entriesStartingIn` and `entriesInPeriod` yield them. A call that sends no window also passes when its request is an object literal without `start` and `end`, such as `listForUser({ userId })` or `listAll(ctx.clockify.timeEntries.listForUser, { userId })`. If a direct call must send its own bounds, write `// raw-time-window: <reason>` on the line above it. The check then accepts the call and prints it with the reason, so a reviewer sees it.

Do not add hours to the start of a day. On the day of a clock change the result is another clock hour: 09:00 in New York on 1 November 2026 is 14:00 UTC, and the start of the day plus nine hours is 13:00 UTC. Use `clockHourIn(day, 9, timeZone)`, and for a number of days take the start of the later day. The check reports the sum as `E_RAW_DAY_HOUR`, and so it reports a length taken off a day start or end, and `setUTCDate` or `setUTCHours` on one. It follows variables and functions of the project, but not a function parameter, a loop variable or an array element. The difference of two times passes. For elapsed time, write `// raw-day-hour: <reason>` on the line above it.

Read the money of a detailed report row with `detailedAmount(row, "EARNED", "EARNED")` from `@apet97/clockify115-sdk/reports`. Clockify rounds the row's own `amount` to a whole minor unit but not the parts of its total, so a sum of `amount` differs from the total. The check reports such a read as `E_ROUNDED_AMOUNT`. To show one row as Clockify shows it, write `// rounded-amount: <reason>` on the line above it.

A report reads `dateRangeStart` and `dateRangeEnd` as wall-clock time in the request's `timeZone`: send `period.from` at `T00:00:00.000Z` and `period.through` at `T23:59:59.999Z` with `timeZone: period.timeZone`, as `reportQuery(ws, period)` does for a scoped client.

To test it, give the emulator the zone and entries near local midnights: `emulateAddon({ manifest, timeZone: "America/New_York", seed: { entries } })`, and set `settings.weekStart` of the user in `emulator.state.users`. The emulator reads list bounds in the caller's time zone as Clockify does, so a handler that sends the period's own instants gets the shifted rows there too. `timeZone` sets the zone of the user who installs the add-on.
