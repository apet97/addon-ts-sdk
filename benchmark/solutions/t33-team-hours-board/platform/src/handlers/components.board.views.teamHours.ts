import type { ViewHandler } from "../generated/handlers.js";
import { projections } from "../generated/projections.js";

const handler: ViewHandler<"components.board.views.teamHours"> = async (
  ctx,
) => {
  const people = new Map<string, { entries: number; seconds: number }>();
  for (const { userId, startedAt, endedAt } of await projections.entries.rows(
    ctx,
  )) {
    if (endedAt === null) continue;
    const sum = people.get(userId) ?? { entries: 0, seconds: 0 };
    people.set(userId, {
      entries: sum.entries + 1,
      seconds: sum.seconds + Math.round((endedAt - startedAt) / 1000),
    });
  }
  return {
    people: [...people]
      .map(([userId, sum]) => ({ userId, ...sum }))
      .sort((a, b) => (a.userId < b.userId ? -1 : 1)),
  };
};
export default handler;
