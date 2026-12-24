import type { JobHandler } from "../generated/handlers.js";

/** The next run starts at most 10 minutes after this one. */
const SOON = 10 * 60_000;

const handler: JobHandler<"jobs.watch"> = async (ctx) => {
  let after: string | undefined;
  do {
    const page = await ctx.storage.list<string>("plans", { after });
    for (const { key, value } of page.items)
      if (Date.parse(value) - ctx.now() < SOON)
        await ctx.jobs.start("act", { subjectId: key });
    after = page.next;
  } while (after);
};
export default handler;
