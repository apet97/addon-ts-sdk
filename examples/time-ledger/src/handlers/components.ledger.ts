import { html } from "@apet97/clockify-addon-sdk/ui/blocks";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import type { ComponentHandler } from "../generated/handlers.js";
import { page } from "../generated/pages.js";
import { database, totals } from "../lib/ledger.js";

const handler: ComponentHandler<"components.ledger"> = async (ctx) => {
  const minimum = ctx.settings.minimumMinutes;
  const { seconds, entries } = await totals(
    database(ctx.db),
    ctx.workspaceId,
    minimum,
  );
  // The projection's own job. Until its first run has read every person, the copy has only a part of the entries.
  const read = await ctx.jobs.status("projection.entries");
  const hours = (seconds / 3600).toFixed(2);
  const counted =
    minimum > 0 ? `entries of at least ${minimum} minutes` : "entries";
  return defineComponent({
    ...page("components.ledger"),
    body: html`<p>
        ${`${entries} finished ${counted}, ${hours} hours in total.`}
      </p>
      ${
        read?.state === "succeeded"
          ? ""
          : html`<p>
              The add-on has not finished its last read of all entries, so the
              total can be incomplete. It reads them again each hour.
            </p>`
      }`,
  })(ctx);
};
export default handler;
