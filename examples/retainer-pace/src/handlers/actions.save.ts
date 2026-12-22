import { listAll } from "@apet97/clockify-addon-sdk/define";
import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import { FormError, parseForm } from "@apet97/clockify-addon-sdk/ui/blocks";
import { startOfDayIn } from "@apet97/clockify115-sdk/dates";
import { majorToMinor, parseMajorUnits } from "@apet97/clockify115-sdk/domain";
import { startJob, type ActionHandler } from "../generated/handlers.js";
import { projections } from "../generated/projections.js";
import { entered, retainerFields, type RetainerValues } from "../lib/forms.js";
import { MAX_PERIOD_DAYS } from "../lib/periods.js";
import { database } from "../lib/retainers.js";

const MAX_HOURS = 10_000;
const CURRENCY = /^[A-Z]{3}$/;

function checked(values: RetainerValues) {
  const { hours, period, days, startDay, timeZone, amount, currency } = values;
  const errors: Partial<Record<keyof RetainerValues, string>> = {};
  if (!(hours > 0 && hours <= MAX_HOURS))
    errors.hours = `Enter hours from more than 0 to ${MAX_HOURS}.`;
  if (
    period === "days" &&
    (!Number.isInteger(days) || days < 1 || days > MAX_PERIOD_DAYS)
  )
    errors.days = `Enter a period from 1 to ${MAX_PERIOD_DAYS} days.`;
  for (const [field, day, zone, message] of [
    ["startDay", startDay, "UTC", "Enter the start day as YYYY-MM-DD."],
    ["timeZone", "2000-01-01", timeZone, "Choose a valid time zone."],
  ] as const)
    try {
      startOfDayIn(day, zone);
    } catch {
      errors[field] = message;
    }
  let minor: number | null = null;
  if (currency && !CURRENCY.test(currency))
    errors.currency = "Enter a three-letter currency code.";
  else if (Boolean(amount) !== Boolean(currency))
    errors[amount ? "currency" : "amount"] =
      "Enter an amount and its currency together.";
  else if (amount)
    try {
      minor = majorToMinor(parseMajorUnits(amount));
      if (minor <= 0) errors.amount = "Enter an amount above zero.";
    } catch {
      errors.amount = "Enter the amount as a decimal number.";
    }
  return { errors, minor };
}

const handler: ActionHandler<"actions.save"> = async (ctx) => {
  const retainer = parseForm(retainerFields, ctx.body);
  const { errors, minor } = checked(retainer);
  if (Object.keys(errors).length) throw new FormError(errors);
  const target = entered(
    retainer.target === "project"
      ? await listAll(ctx.clockify.projects.list)
      : await listAll(ctx.clockify.clients.list),
    retainer.id,
  );
  if (!target)
    throw new FormError({ id: `No ${retainer.target} has this name or ID.` });
  await database(ctx.db).run(
    sql(
      "INSERT INTO retainers (workspace_id, target_kind, target_id, target_name, budget_seconds, amount_minor, currency, period_kind, period_days, start_day, time_zone, rollover, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (workspace_id, target_kind, target_id) DO UPDATE SET target_name = excluded.target_name, budget_seconds = excluded.budget_seconds, amount_minor = excluded.amount_minor, currency = excluded.currency, period_kind = excluded.period_kind, period_days = excluded.period_days, start_day = excluded.start_day, time_zone = excluded.time_zone, rollover = excluded.rollover, updated_at = excluded.updated_at",
      [
        ctx.workspaceId,
        retainer.target,
        target.id,
        target.name,
        Math.round(retainer.hours * 3600),
        minor,
        minor === null ? null : retainer.currency,
        retainer.period,
        retainer.period === "days" ? retainer.days : 0,
        retainer.startDay,
        retainer.timeZone,
        retainer.rollover,
        ctx.now(),
      ],
    ),
  );
  return {
    message: `Saved the retainer of ${target.name}.`,
    saved: target.name,
    reconcile: await startJob(projections.time_entries.job)(ctx),
  };
};
export default handler;
