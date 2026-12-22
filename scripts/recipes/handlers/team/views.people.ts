import {
  HttpError,
  isAdmin,
  json,
  listAll,
} from "@apet97/clockify-addon-sdk/define";
import type { ViewHandler } from "../generated/handlers.js";

const handler: ViewHandler<"views.people"> = async (ctx) => {
  const users = await listAll(ctx.clockify.users.list, {
    status: "ACTIVE",
    "include-roles": true,
  });
  const people = users.map(({ id, name }) => ({ id, name }));
  if (isAdmin(ctx)) return json({ people });
  const viewer = users.find(({ id }) => id === ctx.userId);
  const team = viewer?.roles?.find(
    ({ role }) => role === "TEAM_MANAGER",
  )?.entities;
  if (!Array.isArray(team))
    throw new HttpError(403, "This list is for team managers.");
  const ids = new Set(team.map(({ id }) => id));
  return json({ people: people.filter(({ id }) => ids.has(id)) });
};
export default handler;
