# Count work over midnight, and rest

A shift from 22:00 to 06:00 has two right answers, and the rule that you check decides. For the time worked on a day, `workedDays` splits it at local midnight: 2 hours and 6 hours. For a whole shift, such as pay for a night shift, the shift belongs to the day of its start: `workShifts` keeps it in one piece, and `dayIn(shift.start, timeZone)` names the day. Both count overlapping entries once and join entries that touch. Both count the hours that passed, so a night shift has 9 hours when the clocks go back and 7 when they go forward.

`restBefore` is the rest between the end of one shift and the start of the next. `longestPause` tells a pause from a rest. Choose it well below the rest that the rule asks for, so that a short rest does not pass as a long pause. Read the entries of one person, from some days before the first day that you show: the read finds an entry by its start.

```ts
import {
  dayWindow,
  hoursToMilliseconds,
  json,
  timeEntriesIn,
  viewerCalendar,
  workedDays,
  workShifts,
} from "@apet97/clockify-addon-sdk/define";
import { dayIn } from "@apet97/clockify115-sdk/dates";
import type { ViewHandler } from "../generated/handlers.js";

/** A pause of up to 4 hours belongs to a shift. A longer one is rest. */
const LONGEST_PAUSE = 4;
const REST = hoursToMilliseconds(11);
/** Entries from this many days before the range, for a shift over midnight and the rest before the first shift. */
const DAYS_BEFORE = 2;

const handler: ViewHandler<"components.week.views.rest"> = async (ctx) => {
  const { from, to } = ctx.query;
  const { timeZone } = await viewerCalendar(ctx.clockify, ctx.claims);
  const first = new Date(Date.parse(from) - DAYS_BEFORE * 86_400_000)
    .toISOString()
    .slice(0, 10);
  const entries = [];
  for await (const entry of timeEntriesIn(
    ctx.clockify,
    dayWindow(first, to, timeZone),
    { userId: ctx.userId, types: ["REGULAR"] },
  ))
    entries.push(entry);
  const shown = (day: string) => day >= from && day <= to;
  return json({
    days: [...workedDays(entries, timeZone)]
      .filter(([day]) => shown(day))
      .map(([day, worked]) => ({ day, seconds: worked / 1000 })),
    shortRests: workShifts(entries, { longestPause: LONGEST_PAUSE })
      .filter(({ start }) => shown(dayIn(start, timeZone)))
      .filter(({ restBefore = Infinity }) => restBefore < REST)
      .map(({ start, restBefore }) => ({ start, restBefore })),
  });
};
export default handler;
```
