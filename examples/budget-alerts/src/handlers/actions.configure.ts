import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import { FormError, parseForm } from "@apet97/clockify-addon-sdk/ui/blocks";
import { startOfDayIn } from "@apet97/clockify115-sdk/dates";
import { startJob, type ActionHandler } from "../generated/handlers.js";
import { projections } from "../generated/projections.js";
import { assertNever, database, thresholdsOf } from "../lib/budgets.js";
import {
  MIN_SECRET_LENGTH,
  SIGNING_SECRET,
  signingSecret,
} from "../lib/delivery.js";
import { configFields } from "../lib/views.js";

const handler: ActionHandler<"actions.configure"> = async (ctx) => {
  const db = database(ctx.db);
  const saved = (await signingSecret(ctx)) !== undefined;
  const values = parseForm(configFields(saved), ctx.body);
  const errors: Record<string, string> = {};
  const thresholds = thresholdsOf(values.thresholds);
  if ("invalid" in thresholds) errors.thresholds = thresholds.invalid;
  const destination = values.destination.trim() || null;
  const problem =
    destination === null ? undefined : ctx.outside.alerts.problem(destination);
  if (problem)
    errors.destination = `Enter an https address on a public host (${problem}).`;
  const change = values.secret;
  let signed = saved;
  switch (change.kind) {
    case "keep":
      break;
    case "replace":
      signed = true;
      if (change.secret.trim().length < MIN_SECRET_LENGTH)
        errors.secret = `Use at least ${MIN_SECRET_LENGTH} characters.`;
      break;
    case "clear":
      signed = false;
      break;
    default:
      return assertNever(change);
  }
  if (destination && !signed)
    errors.secret = `Enter a signing secret of at least ${MIN_SECRET_LENGTH} characters.`;
  try {
    startOfDayIn("2000-01-01", values.timeZone);
  } catch {
    errors.timeZone = "Choose a valid time zone.";
  }
  if (Object.keys(errors).length || "invalid" in thresholds)
    throw new FormError(errors);
  // The secret comes before the URL that needs it, and leaves after it.
  if (change.kind === "replace")
    await ctx.secrets.put(SIGNING_SECRET, change.secret.trim());
  await db.run(
    sql(
      "INSERT INTO config (workspace_id, thresholds, destination, time_zone, evaluated_at, saves) VALUES (?, ?, ?, ?, 0, 1) ON CONFLICT (workspace_id) DO UPDATE SET thresholds = excluded.thresholds, destination = excluded.destination, time_zone = excluded.time_zone, saves = config.saves + 1",
      [ctx.workspaceId, thresholds.join(", "), destination, values.timeZone],
    ),
  );
  if (change.kind === "clear") await ctx.secrets.delete(SIGNING_SECRET);
  const recompute = await startJob(projections.time_entries.job)(ctx);
  return {
    message:
      recompute.status === "started"
        ? "Saved. The budgets are recomputed now."
        : "Saved. The next recompute uses these settings.",
    recompute,
  };
};
export default handler;
