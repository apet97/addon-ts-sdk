import { FormError, parseForm } from "@apet97/clockify-addon-sdk/ui/blocks";
import type { ActionHandler } from "../generated/handlers.js";
import {
  MAX_APPROVER_LENGTH,
  activeClients,
  approverFields,
  saveApprovers,
} from "../lib/approvers.js";
import { database } from "../lib/reviews.js";

const handler: ActionHandler<"actions.save"> = async (ctx) => {
  const { clients } = await activeClients(ctx.clockify);
  const values = parseForm(approverFields(clients), ctx.body);
  const named = new Map(
    clients.map(({ id }) => [id, values[`client-${id}`].trim()]),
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
  await saveApprovers(database(ctx.db), ctx.workspaceId, named);
  const saved = [...named.values()].filter(Boolean).length;
  return {
    message: `Saved ${saved} ${saved === 1 ? "approver" : "approvers"}.`,
  };
};
export default handler;
