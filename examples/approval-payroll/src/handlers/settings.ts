import { form } from "@apet97/clockify-addon-sdk/ui/blocks";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import type { ComponentHandler } from "../generated/handlers.js";
import { page } from "../generated/pages.js";
import { people } from "../lib/people.js";
import { rosterOf, settingsFields, settingsValues } from "../lib/settings.js";

const handler: ComponentHandler<"settings"> = async (ctx) => {
  const config = await people(ctx.storage);
  return defineComponent({
    ...page("settings"),
    body: [
      "Tick the managers who prepare and approve each week, and the payroll officers who confirm it. The person who approves a week cannot also confirm it. Confirmed weeks go to the payroll system address once each.",
      form({
        id: "people",
        action: "/actions/save",
        fields: settingsFields(await rosterOf(ctx.clockify, config)),
        submit: "Save",
        values: settingsValues(config),
      }),
    ],
  })(ctx);
};
export default handler;
