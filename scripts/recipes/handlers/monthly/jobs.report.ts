import {
  entryMilliseconds,
  timeEntriesIn,
} from "@apet97/clockify-addon-sdk/define";
import { dayIn, localPeriod } from "@apet97/clockify115-sdk/dates";
import type { JobHandler } from "../generated/handlers.js";

/** The zone and the period that the request names. */
const PERIOD = { timeZone: "Europe/Belgrade", period: "month" } as const;

const handler: JobHandler<"jobs.report"> = async (ctx) => {
  const { timeZone } = PERIOD;
  const current = localPeriod(dayIn(ctx.now(), timeZone), PERIOD);
  // The first run begins with the month that ended last.
  let day =
    (await ctx.storage.get<string>("report", "next"))?.value ??
    dayIn(Date.parse(current.start) - 1, timeZone);
  while (day < current.from) {
    const month = localPeriod(day, PERIOD);
    let milliseconds = 0;
    for await (const entry of timeEntriesIn(ctx.clockify, month, {
      types: ["REGULAR"],
    }))
      milliseconds += entryMilliseconds(entry);
    // The month is the key, so a run that stopped here writes the same report again and not a second one.
    await ctx.storage.put("reports", month.from.slice(0, 7), {
      seconds: milliseconds / 1000,
    });
    // Only now is the month done. The next one begins on the day after its last.
    day = dayIn(month.end, timeZone);
    await ctx.storage.put("report", "next", day);
  }
};
export default handler;
