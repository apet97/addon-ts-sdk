import {
  entryHours,
  HttpError,
  listAll,
  round,
  timeEntriesIn,
} from "@apet97/clockify-addon-sdk/define";
import type { ViewHandler } from "../generated/handlers.js";

const handler: ViewHandler<"components.utilization.views.utilization"> = async (
  ctx,
) => {
  const { start, end, capacityHours } = ctx.query;
  if (!(capacityHours > 0))
    throw new HttpError(400, "capacityHours must be above 0.");
  const window = ctx.days(start, end, "UTC");
  // Clockify's own filter for the people who are active in the workspace is `status: "ACTIVE"`. The emulator
  // answers 501 for it, because its users carry no workspace membership. This filter is on the account: it leaves
  // out an invited person who never registered, but it keeps a member whom an admin deactivated.
  const active = (
    await listAll(ctx.clockify.users.list, {
      status: "ALL",
      "include-roles": false,
    })
  ).filter((user) => user.status === "ACTIVE");
  const hours = new Map(active.map((user) => [user.id, 0]));
  for await (const entry of timeEntriesIn(ctx.clockify, window, {
    userIds: [...hours.keys()],
    types: ["REGULAR"],
  }))
    hours.set(entry.userId, (hours.get(entry.userId) ?? 0) + entryHours(entry));
  const users = active
    .map((user) => {
      const logged = hours.get(user.id) ?? 0;
      return {
        userId: user.id,
        name: user.name,
        hours: round(logged),
        utilization: round((logged / capacityHours) * 100, 1),
      };
    })
    .sort(
      (a, b) =>
        a.name.localeCompare(b.name) || a.userId.localeCompare(b.userId),
    );
  return { users };
};
export default handler;
