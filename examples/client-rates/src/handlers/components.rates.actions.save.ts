import { listAll, viewerCalendar } from "@apet97/clockify-addon-sdk/define";
import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import { FormError } from "@apet97/clockify-addon-sdk/ui/blocks";
import type { ActionHandler } from "../generated/handlers.js";
import { EVERYBODY } from "../lib/rules.js";
import { startRun } from "../lib/start.js";
import { database } from "../lib/store.js";

/** Clockify takes whole numbers below 2^31 as an amount. */
const MAX_AMOUNT = 2 ** 31 - 1;

const handler: ActionHandler<"components.rates.actions.save"> = async (ctx) => {
  const { client: clientId, person, rate, since } = ctx.body;
  const amount = Math.round(rate * 100);
  if (rate === 0)
    throw new FormError({
      rate: "Clockify reads 0 as no rate. For free work, make the project or the time not billable. To take a rate off, press Remove.",
    });
  if (
    !(amount > 0) ||
    amount > MAX_AMOUNT ||
    Math.abs(amount - rate * 100) > 1e-6 * Math.max(1, rate)
  )
    throw new FormError({
      rate: `Enter an amount from 0.01 to ${MAX_AMOUNT / 100} with at most two decimals.`,
    });
  const clients = await listAll(ctx.clockify.clients.list);
  const client = clients.find(({ id }) => id === clientId);
  if (!client || client.archived)
    throw new FormError({ client: "Choose an active client." });
  const userId = person === "everybody" ? EVERYBODY : person;
  if (userId !== EVERYBODY) {
    const users = await listAll(ctx.clockify.users.list, {
      status: "ACTIVE",
      "include-roles": false,
    });
    if (!users.some(({ id }) => id === userId))
      throw new FormError({ person: "Choose a person who works here." });
  }
  const { timeZone } = await viewerCalendar(ctx.clockify, ctx.claims);
  const start = Date.parse(ctx.days(since, since, timeZone).start);
  if (start > ctx.now())
    throw new FormError({ since: "Choose today or a day before." });
  const db = database(ctx.db);
  await db.run(
    sql(
      "INSERT INTO client_rates (workspace_id, client_id, user_id, amount, since_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (workspace_id, client_id, user_id) DO UPDATE SET amount = excluded.amount, since_at = excluded.since_at",
      [ctx.workspaceId, clientId, userId, amount, start],
    ),
  );
  return {
    message: `Saved. ${await startRun(db, ctx.workspaceId, ctx.jobs)}`,
  };
};
export default handler;
