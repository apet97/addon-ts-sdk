import type { JobHandler } from "../generated/handlers.js";
import { isUnderWay, reminderDays } from "../lib/days.js";
import { dueReminders } from "../lib/due.js";
import { makePlan, PROFILES } from "../lib/plan.js";
import { sendReminder, TOKEN } from "../lib/slack.js";
import {
  queueStatements,
  resultStatement,
  takeStatement,
} from "../lib/store.js";

/** One run stays below the 1,000 database queries that Cloudflare allows. The next run goes on with the others. */
const REMINDERS = 20;

const handler: JobHandler<"jobs.remind"> = async (ctx) => {
  const days = reminderDays(ctx.now());
  if (!Object.values(days).some((day) => isUnderWay(day, ctx.now())))
    return { sent: 0 };
  const { due, failure } = await dueReminders(
    ctx.clockify,
    await makePlan(ctx, PROFILES),
    ctx.now(),
  );
  const queue =
    (await ctx.fencedAtomic(queueStatements(ctx, due, ctx.now()))).at(-1) ?? [];
  const token = await ctx.secrets.get(TOKEN);
  if (!token) return { sent: 0 };
  const saves = (await ctx.storage.get("slack", "saved"))?.revision ?? 1;
  let sent = 0;
  for (const row of queue.slice(0, REMINDERS)) {
    const turn = due.find(
      ({ day, userId }) => day === row.day && userId === row.user_id,
    );
    if (!turn) continue;
    const [taken] = await ctx.fencedAtomic([
      takeStatement(ctx, turn, ctx.now()),
    ]);
    if (!taken?.length) continue;
    const { day, userId, person, text } = turn;
    const message = { id: `${day}:${userId}`, email: person.email, text };
    const result = await sendReminder(ctx, { token, saves }, message);
    await ctx.fencedAtomic([resultStatement(ctx, turn, result)]);
    if (result.outcome === "sent") sent++;
  }
  // The tab says that this run failed. The next one asks Clockify again.
  if (failure) throw failure;
  return { sent };
};
export default handler;
