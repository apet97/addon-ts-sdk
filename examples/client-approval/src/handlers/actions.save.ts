import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import { FormError, parseForm } from "@apet97/clockify-addon-sdk/ui/blocks";
import type { ActionHandler } from "../generated/handlers.js";
import {
  MAX_APPROVER_LENGTH,
  activeClients,
  approverFields,
} from "../lib/approvers.js";
import { database } from "../lib/reviews.js";

const handler: ActionHandler<"actions.save"> = async (ctx) => {
  const { clients } = await activeClients(ctx.clockify);
  const values = parseForm(approverFields(clients), ctx.body);
  const named = new Map(
    clients.map(({ id }) => [id, (values[`client-${id}`] ?? "").trim()]),
  );
  const errors = Object.fromEntries(
    [...named]
      .filter(([, approver]) => approver.length > MAX_APPROVER_LENGTH)
      .map(([id]) => [
        `client-${id}`,
        `Enter at most ${MAX_APPROVER_LENGTH} characters.`,
      ]),
  );
  if (Object.keys(errors).length) throw new FormError(errors);
  await database(ctx.db).atomic(
    [...named].map(([clientId, approver]) =>
      approver
        ? sql(
            "INSERT INTO approvers (workspace_id, client_id, approver, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (workspace_id, client_id) DO UPDATE SET approver = excluded.approver, updated_at = excluded.updated_at",
            [ctx.workspaceId, clientId, approver, ctx.now()],
          )
        : sql(
            "DELETE FROM approvers WHERE workspace_id = ? AND client_id = ?",
            [ctx.workspaceId, clientId],
          ),
    ),
  );
  const saved = [...named.values()].filter(Boolean).length;
  return {
    message: `Saved ${saved} ${saved === 1 ? "approver" : "approvers"}.`,
  };
};
export default handler;
