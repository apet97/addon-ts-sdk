import type { ViewHandler } from "../generated/handlers.js";
import { database, listNotes } from "../lib/notes.js";

const handler: ViewHandler<"components.notes.views.notes"> = async (ctx) => ({
  notes: await listNotes(database(ctx.db), ctx.workspaceId),
});
export default handler;
