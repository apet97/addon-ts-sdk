import { json } from "@apet97/clockify-addon-sdk/define";
import type { ActionHandler } from "../generated/handlers.js";
import { addNote, database } from "../lib/notes.js";

const handler: ActionHandler<"components.notes.actions.addNote"> = async (
  ctx,
) =>
  json(
    await addNote(database(ctx.db), ctx.workspaceId, ctx.body.text, ctx.now()),
    201,
  );
export default handler;
