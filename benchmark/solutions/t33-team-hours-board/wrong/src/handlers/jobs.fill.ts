import { listAll } from "@apet97/clockify-addon-sdk/define";
import type { JobHandler } from "../generated/handlers.js";
import { database, store } from "../lib/entries.js";

const handler: JobHandler<"jobs.fill"> = async (ctx) => {
  const { users, timeEntries } = ctx.clockify;
  for (const { id } of await listAll(users.list, { "include-roles": false }))
    for (const entry of await listAll(timeEntries.listForUser, { userId: id }))
      await store(database(ctx.db), ctx.workspaceId, entry);
};
export default handler;
