import { form, secret } from "@apet97/clockify-addon-sdk/ui/blocks";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import type { ComponentHandler } from "../generated/handlers.js";
import { page } from "../generated/pages.js";

const handler: ComponentHandler<"components.panel"> = async (ctx) => {
  // The page says whether an address is saved, and never shows it.
  const set = (await ctx.secrets.get("hook")) !== undefined;
  return defineComponent({
    ...page("components.panel"),
    body: form({
      id: "connect",
      action: "/actions/connect",
      fields: [secret({ id: "hook", name: "Webhook address", set })],
      submit: "Test and save",
    }),
  })(ctx);
};
export default handler;
