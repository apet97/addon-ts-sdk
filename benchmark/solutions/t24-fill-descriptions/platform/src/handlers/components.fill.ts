import type { ComponentHandler } from "../generated/handlers.js";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import { text } from "@apet97/clockify-addon-sdk/define";
import { date, form } from "@apet97/clockify-addon-sdk/ui/blocks";
import { page } from "../generated/pages.js";
// Each form calls an action that has no generated button. After a success the page is drawn again.
const handler: ComponentHandler<"components.fill"> = defineComponent({
  ...page("components.fill"),
  body: [
    form({
      id: "fill",
      action: "/api/fill-descriptions",
      fields: [
        date({ id: "start", name: "Start", value: "", required: true }),
        date({ id: "end", name: "End", value: "", required: true }),
        text({ id: "text", name: "Text", value: "", required: true }),
      ],
      submit: "Fill",
      values: {},
    }),
  ],
});
export default handler;
