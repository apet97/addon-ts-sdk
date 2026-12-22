import {
  entryHours,
  listAll,
  round,
  timeEntriesIn,
} from "@apet97/clockify-addon-sdk/define";
import type { ViewHandler } from "../generated/handlers.js";

interface Client {
  clientId: string | null;
  clientName: string;
}
const NO_CLIENT: Client = { clientId: null, clientName: "No client" };

const handler: ViewHandler<"components.clients.views.clientHours"> = async (
  ctx,
) => {
  const window = ctx.days(ctx.query.start, ctx.query.end, "UTC");
  const names = new Map(
    (await listAll(ctx.clockify.clients.list)).map((client) => [
      client.id,
      client.name,
    ]),
  );
  const clientOf = new Map<string, Client>();
  for (const project of await listAll(ctx.clockify.projects.list))
    if (project.clientId)
      clientOf.set(project.id, {
        clientId: project.clientId,
        clientName: names.get(project.clientId) ?? project.clientName ?? "",
      });
  const totals = new Map<string | null, Client & { hours: number }>();
  for await (const entry of timeEntriesIn(ctx.clockify, window, {
    types: ["REGULAR"],
  })) {
    const client = clientOf.get(entry.projectId ?? "") ?? NO_CLIENT;
    const total = totals.get(client.clientId) ?? { ...client, hours: 0 };
    total.hours += entryHours(entry);
    totals.set(client.clientId, total);
  }
  const clients = [...totals.values()]
    .map((total) => ({ ...total, hours: round(total.hours) }))
    .sort(
      (a, b) => b.hours - a.hours || a.clientName.localeCompare(b.clientName),
    );
  return { clients };
};
export default handler;
