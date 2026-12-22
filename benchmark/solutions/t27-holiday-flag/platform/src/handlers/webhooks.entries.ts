import { deliveredEntry, writeOnce } from "@apet97/clockify-addon-sdk/define";
import { iterPages, type PaginatedRequest } from "@apet97/clockify115-sdk/iter";
import { timeEntryUpdate } from "@apet97/clockify115-sdk/updates";
import type { WebhookHandler } from "../generated/handlers.js";
import { localDay } from "../lib/days.js";

const PREFIX = "[Holiday] ";
const PASSES = 4;

type Holiday = {
  datePeriod?: { startDate?: string; endDate?: string };
  occursAnnually?: boolean;
  everyoneIncludingNew?: boolean;
  userIds?: string[];
};

/** Whether a holiday covers a calendar day; a yearly holiday counts in every year. */
function covers(holiday: Holiday, day: string) {
  const start = holiday.datePeriod?.startDate?.slice(0, 10);
  const end = holiday.datePeriod?.endDate?.slice(0, 10) ?? start;
  if (!start || !end) return false;
  if (!holiday.occursAnnually) return start <= day && day <= end;
  const year = Number(day.slice(0, 4));
  const span = Number(end.slice(0, 4)) - Number(start.slice(0, 4));
  for (const first of [year, year - 1])
    if (
      `${first}${start.slice(4)}` <= day &&
      day <= `${first + span}${end.slice(4)}`
    )
      return true;
  return false;
}

const handler: WebhookHandler<"webhooks.entries"> = async (ctx) => {
  const { id } = ctx.payload;
  const read = () => ctx.clockify.timeEntries.get({ timeEntryId: id });
  const entry = await deliveredEntry(ctx.clockify, ctx);
  const userId = entry?.userId;
  if (!userId || !entry.timeInterval.end) return;
  let timeZone = "UTC";
  for await (const { items } of iterPages(
    (page: PaginatedRequest) =>
      ctx.clockify.users.list({
        ...page,
        "include-roles": false,
        status: "ALL",
      }),
    {},
    { pageSize: 50, maxPages: 1000 },
  ))
    for (const user of items)
      if (user.id === userId) timeZone = user.settings?.timeZone || "UTC";
  const holidays = (await ctx.clockify.holidays.list({})) as Holiday[];
  const onHoliday = ({ timeInterval }: typeof entry) =>
    holidays.some(
      (holiday) =>
        (holiday.everyoneIncludingNew ||
          (holiday.userIds ?? []).includes(userId)) &&
        covers(holiday, localDay(timeInterval.start, timeZone)),
    );
  if (!onHoliday(entry)) return;
  // A write answered 429 or 5xx may have been applied (AM-4), so it is never resent as such. Each pass and
  // each send reads the entry again and writes only if it is still on a holiday and not flagged: a person's change
  // stays, and the prefix never doubles.
  for (let pass = 1; pass <= PASSES; pass++) {
    const result = await writeOnce(
      (current) => {
        const description: string = current.description ?? "";
        return ctx.clockify.timeEntries.update({
          timeEntryId: id,
          body: timeEntryUpdate.body(current, {
            billable: false,
            description: description.startsWith(PREFIX)
              ? description
              : PREFIX + description,
          }),
        });
      },
      {
        read: async () => {
          const current = await read();
          const flagged =
            current.description?.startsWith(PREFIX) &&
            current.billable === false;
          return flagged || !onHoliday(current) ? undefined : current;
        },
      },
    );
    if (result.status === "not-needed") return;
  }
  throw new Error(`Entry ${id} is still not flagged.`);
};
export default handler;
