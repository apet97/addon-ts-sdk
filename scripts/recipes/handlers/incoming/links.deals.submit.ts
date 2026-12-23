import { HttpError } from "@apet97/clockify-addon-sdk/define";
import type { LinkSubmitHandler } from "../generated/handlers.js";

/** The parts of the call that the add-on uses, or undefined for a call that is not about a won deal. */
function wonDeal(body: unknown) {
  if (typeof body !== "object" || body === null) return;
  const { id, name, stage } = body as Record<string, unknown>;
  if (stage !== "won") return;
  if (typeof id !== "number" || typeof name !== "string" || !name.trim())
    throw new HttpError(400, "A won deal needs an id and a name.");
  return { id, name: name.trim() };
}

const handler: LinkSubmitHandler<"links.deals.submit"> = async (ctx) => {
  const deal = wonDeal(ctx.body);
  if (!deal) return { ok: true };
  // The ID of the deal names the run, so a call that comes twice does not start two runs at a time.
  const started = await ctx.jobs.start("project", {
    subjectId: `deal-${deal.id}`,
    data: deal,
  });
  // Without a 2xx the sender calls again later.
  if (started.status === "refused" && started.reason !== "already-running")
    throw new HttpError(503, "The add-on is busy. Send this again.");
  return { ok: true };
};
export default handler;
