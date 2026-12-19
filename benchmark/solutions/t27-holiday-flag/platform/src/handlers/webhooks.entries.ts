import { iterPages, type PaginatedRequest } from "@apet97/clockify115-sdk/iter";
import type { WebhookHandler } from "../generated/handlers.js";
import { localDay } from "../lib/days.js";
import { retrying } from "../lib/retry.js";

const PREFIX = "[Holiday] ";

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
  const id = (ctx.payload as { id?: string }).id;
  if (!id) return;
  const entry = (await retrying(
    () => ctx.clockify.timeEntries.get({ timeEntryId: id }),
    { repeatable: true },
  )) as any;
  const userId: string | undefined = entry.userId;
  if (!userId || !entry.timeInterval?.end) return;
  let timeZone = "UTC";
  for await (const { items } of iterPages(
    (page: PaginatedRequest) =>
      retrying(
        () =>
          ctx.clockify.users.list({
            ...page,
            "include-roles": false,
            status: "ALL",
          }),
        { repeatable: true },
      ),
    {},
    { pageSize: 50, maxPages: 1000 },
  ))
    for (const user of items as any[])
      if (user.id === userId) timeZone = user.settings?.timeZone || "UTC";
  const day = localDay(entry.timeInterval.start, timeZone);
  const holidays = (await retrying(() => ctx.clockify.holidays.list({}), {
    repeatable: true,
  })) as Holiday[];
  const applies = holidays.some(
    (holiday) =>
      (holiday.everyoneIncludingNew ||
        (holiday.userIds ?? []).includes(userId)) &&
      covers(holiday, day),
  );
  if (!applies) return;
  const description: string = entry.description ?? "";
  if (description.startsWith(PREFIX) && entry.billable === false) return;
  await retrying(() =>
    ctx.clockify.timeEntries.update({
      timeEntryId: id,
      start: entry.timeInterval.start,
      end: entry.timeInterval.end,
      billable: false,
      description: description.startsWith(PREFIX)
        ? description
        : PREFIX + description,
      ...(entry.projectId && { projectId: entry.projectId }),
      ...(entry.taskId && { taskId: entry.taskId }),
      ...(entry.tagIds?.length && { tagIds: entry.tagIds }),
      ...(entry.type && { type: entry.type }),
    } as never),
  );
};
export default handler;
