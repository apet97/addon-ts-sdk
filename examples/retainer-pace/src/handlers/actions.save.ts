import { json } from "@apet97/clockify-addon-sdk/define";
import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import { startOfDayIn } from "@apet97/clockify115-sdk/dates";
import { majorToMinor, parseMajorUnits } from "@apet97/clockify115-sdk/domain";
import { startJob, type ActionHandler } from "../generated/handlers.js";
import { MAX_PERIOD_DAYS } from "../lib/periods.js";
import { database } from "../lib/retainers.js";

const MAX_HOURS = 10_000;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const CURRENCY = /^[A-Z]{3}$/;

type Body = Readonly<Record<string, unknown>>;

function retainerOf(body: Body, timeZone: unknown) {
  const {
    target,
    id,
    hours,
    amount,
    currency,
    period,
    days,
    startDay,
    rollover,
  } = body;
  const zone = body.timeZone ?? timeZone;
  if (target !== "project" && target !== "client")
    return "Choose a project or a client.";
  if (typeof id !== "string" || !id) return "Choose the project or client.";
  if (typeof hours !== "number" || !(hours > 0 && hours <= MAX_HOURS))
    return `Enter hours from more than 0 to ${MAX_HOURS}.`;
  if (period !== "month" && period !== "week" && period !== "days")
    return "Choose month, week or a number of days.";
  const length = period === "days" ? days : 0;
  if (
    period === "days" &&
    (typeof length !== "number" ||
      !Number.isInteger(length) ||
      length < 1 ||
      length > MAX_PERIOD_DAYS)
  )
    return `Enter a period from 1 to ${MAX_PERIOD_DAYS} days.`;
  if (
    typeof startDay !== "string" ||
    !DAY.test(startDay) ||
    Number.isNaN(Date.parse(startDay))
  )
    return "Enter the start day as YYYY-MM-DD.";
  if (typeof zone !== "string") return "Choose a time zone.";
  try {
    startOfDayIn(startDay, zone);
  } catch {
    return "Choose a valid time zone and start day.";
  }
  if (rollover !== "none" && rollover !== "carry")
    return "Choose no rollover or carry.";
  if ((amount === undefined) !== (currency === undefined))
    return "Enter an amount and its currency together.";
  if (
    currency !== undefined &&
    (typeof currency !== "string" || !CURRENCY.test(currency))
  )
    return "Enter a three-letter currency code.";
  let minor: number | null = null;
  if (amount !== undefined) {
    try {
      minor = majorToMinor(parseMajorUnits(amount));
    } catch {
      return "Enter the amount as a decimal number.";
    }
    if (minor <= 0) return "Enter an amount above zero.";
  }
  return {
    target,
    id,
    seconds: Math.round(hours * 3600),
    minor,
    currency: minor === null ? null : String(currency),
    period,
    days: Number(length),
    startDay,
    zone,
    rollover,
  };
}

const handler: ActionHandler<"actions.save"> = async (ctx) => {
  const retainer = retainerOf(
    typeof ctx.body === "object" && ctx.body !== null ? (ctx.body as Body) : {},
    ctx.claims.timezone,
  );
  if (typeof retainer === "string") return json({ error: retainer }, 400);
  const { name = retainer.id } =
    retainer.target === "project"
      ? await ctx.clockify.projects.get({ projectId: retainer.id })
      : await ctx.clockify.clients.get({ clientId: retainer.id });
  await database(ctx.db).run(
    sql(
      "INSERT INTO retainers (workspace_id, target_kind, target_id, target_name, budget_seconds, amount_minor, currency, period_kind, period_days, start_day, time_zone, rollover, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (workspace_id, target_kind, target_id) DO UPDATE SET target_name = excluded.target_name, budget_seconds = excluded.budget_seconds, amount_minor = excluded.amount_minor, currency = excluded.currency, period_kind = excluded.period_kind, period_days = excluded.period_days, start_day = excluded.start_day, time_zone = excluded.time_zone, rollover = excluded.rollover, updated_at = excluded.updated_at",
      [
        ctx.workspaceId,
        retainer.target,
        retainer.id,
        name,
        retainer.seconds,
        retainer.minor,
        retainer.currency,
        retainer.period,
        retainer.days,
        retainer.startDay,
        retainer.zone,
        retainer.rollover,
        Date.now(),
      ],
    ),
  );
  return { saved: name, reconcile: await startJob("reconcile")(ctx) };
};
export default handler;
