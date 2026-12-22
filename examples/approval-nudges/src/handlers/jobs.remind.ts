import type { JobHandler } from "../generated/handlers.js";
import { isDayUnderWay, reminderDays } from "../lib/days.js";
import { dueReminders } from "../lib/due.js";
import { makePlan, PROFILES } from "../lib/plan.js";
import { sendReminder, TOKEN } from "../lib/slack.js";
import {
  queueStatements,
  resultStatement,
  takeStatement,
} from "../lib/store.js";

interface Moment {
  readonly at: number;
}

/** One run stays below the 1,000 database queries that Cloudflare allows. The next run goes on with the others. */
const REMINDERS = 20;

const handler: JobHandler<"jobs.remind"> = async (ctx) => {
  const now = ctx.now();
  const saved = await ctx.storage.get<Moment>("slack", "saved");
  const looked = await ctx.storage.get<Moment>("job", "looked");
  // Slack got its token at `saved`. Mornings before that had no reminder to miss.
  const lookedAt = looked?.value.at ?? saved?.value.at ?? now;
  if (
    !Object.values(reminderDays(now)).some((day) =>
      isDayUnderWay(day, lookedAt, now),
    )
  )
    return { sent: 0 };
  const { due, unread, failure } = await dueReminders(
    ctx.clockify,
    await makePlan(ctx, PROFILES),
    { lookedAt, now },
  );
  const rows = (
    await ctx.fencedAtomic(queueStatements(ctx, [...due, ...unread], now))
  ).at(-1);
  // A run that fails before this line has not looked. The next one looks at the same mornings, also when they are over.
  await ctx.storage.put("job", "looked", { at: now });
  const token = await ctx.secrets.get(TOKEN);
  if (!token) return { sent: 0 };
  const queue = (rows ?? []).flatMap(
    (row) =>
      due.find(
        ({ day, userId }) => day === row.day && userId === row.user_id,
      ) ?? [],
  );
  let sent = 0;
  for (const turn of queue.slice(0, REMINDERS)) {
    const [taken] = await ctx.fencedAtomic([
      takeStatement(ctx, turn, ctx.now()),
    ]);
    if (!taken?.length) continue;
    const { day, userId, person, text } = turn;
    const message = { id: `${day}:${userId}`, email: person.email, text };
    const result = await sendReminder(
      ctx,
      { token, saves: saved?.revision ?? 1 },
      message,
    );
    await ctx.fencedAtomic([resultStatement(ctx, turn, result)]);
    if (result.outcome === "sent") sent++;
  }
  // The tab says that this run failed. The next one asks Clockify again.
  if (failure) throw failure;
  return { sent };
};
export default handler;
