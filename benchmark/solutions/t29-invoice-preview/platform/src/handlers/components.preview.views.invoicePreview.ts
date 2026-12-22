import {
  json,
  listAll,
  viewerCalendar,
} from "@apet97/clockify-addon-sdk/define";
import type { ViewHandler } from "../generated/handlers.js";
import { invoicePreview } from "../lib/preview.js";

// The view's ADMINS access level already answers 403 to anyone else.
const handler: ViewHandler<"components.preview.views.invoicePreview"> = async (
  ctx,
) => {
  const { clientId, from, to } = ctx.query;
  const { timeZone } = await viewerCalendar(ctx.clockify, ctx.claims);
  const projects = await listAll(ctx.clockify.projects.list);
  return json(
    await invoicePreview(
      ctx.clockify,
      projects.filter((project) => project.clientId === clientId),
      ctx.days(from, to, timeZone),
    ),
  );
};
export default handler;
