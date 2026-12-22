import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import { FormError, parseForm } from "@apet97/clockify-addon-sdk/ui/blocks";
import { startOfDayIn } from "@apet97/clockify115-sdk/dates";
import { startJob, type ActionHandler } from "../generated/handlers.js";
import { projections } from "../generated/projections.js";
import {
  assertNever,
  configOf,
  database,
  thresholdsOf,
} from "../lib/budgets.js";
import { destinationProblem, MIN_SECRET_LENGTH } from "../lib/delivery.js";
import { configFields } from "../lib/views.js";

const handler: ActionHandler<"actions.configure"> = async (ctx) => {
  const db = database(ctx.db);
  const saved = await configOf(db, ctx.workspaceId);
  const values = parseForm(configFields(saved.secret !== null), ctx.body);
  const errors: Record<string, string> = {};
  const thresholds = thresholdsOf(values.thresholds);
  if ("invalid" in thresholds) errors.thresholds = thresholds.invalid;
  const destination = values.destination.trim() || null;
  const problem =
    destination === null ? undefined : destinationProblem(destination);
  if (problem)
    errors.destination = `Enter an https address on a public host (${problem}).`;
  const change = values.secret;
  let secret = saved.secret;
  switch (change.kind) {
    case "keep":
      break;
    case "replace":
      secret = change.secret.trim();
      if (secret.length < MIN_SECRET_LENGTH)
        errors.secret = `Use at least ${MIN_SECRET_LENGTH} characters.`;
      break;
    case "clear":
      secret = null;
      break;
    default:
      return assertNever(change);
  }
  if (destination && secret === null)
    errors.secret = `Enter a signing secret of at least ${MIN_SECRET_LENGTH} characters.`;
  try {
    startOfDayIn("2000-01-01", values.timeZone);
  } catch {
    errors.timeZone = "Choose a valid time zone.";
  }
  if (Object.keys(errors).length || "invalid" in thresholds)
    throw new FormError(errors);
  await db.run(
    sql(
      "INSERT INTO config (workspace_id, thresholds, destination, secret, time_zone, evaluated_at) VALUES (?, ?, ?, ?, ?, 0) ON CONFLICT (workspace_id) DO UPDATE SET thresholds = excluded.thresholds, destination = excluded.destination, secret = excluded.secret, time_zone = excluded.time_zone",
      [
        ctx.workspaceId,
        thresholds.join(", "),
        destination,
        secret,
        values.timeZone,
      ],
    ),
  );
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
