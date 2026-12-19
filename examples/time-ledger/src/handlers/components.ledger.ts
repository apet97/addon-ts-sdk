import { html } from "@apet97/clockify-addon-sdk/ui/blocks";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import type { ComponentHandler } from "../generated/handlers.js";
import { page } from "../generated/pages.js";
import { database, totals } from "../lib/ledger.js";

const handler: ComponentHandler<"components.ledger"> = async (ctx) => {
  const { seconds, entries } = await totals(database(ctx.db), ctx.workspaceId);
  const hours = (seconds / 3600).toFixed(2);
  return defineComponent({
    ...page("components.ledger"),
    body: html`<p>
      ${String(entries)} finished entries, ${hours} hours in total.
    </p>`,
  })(ctx);
};
export default handler;
