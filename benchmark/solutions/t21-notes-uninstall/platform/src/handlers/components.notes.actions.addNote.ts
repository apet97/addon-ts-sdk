import { json, readBody } from "@apet97/clockify-addon-sdk/define";
import type { ActionHandler } from "../generated/handlers.js";
import { addNote, database } from "../lib/notes.js";

const handler: ActionHandler<"components.notes.actions.addNote"> = async (
  ctx,
) => {
  // The handler checks the body itself: a `body` declaration in the spec does not type-check in the
  // generated code. A missing or empty text answers 400.
  const { text } = readBody({ text: "string" }, ctx.body);
  return json(
    await addNote(database(ctx.db), ctx.workspaceId, text, ctx.now()),
    201,
  );
};
export default handler;
