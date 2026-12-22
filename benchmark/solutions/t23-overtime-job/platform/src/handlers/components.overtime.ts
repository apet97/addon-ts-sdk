import type { ComponentHandler } from "../generated/handlers.js";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import { date, form } from "@apet97/clockify-addon-sdk/ui/blocks";
import { page } from "../generated/pages.js";
// Each form calls an action that has no generated button. After a success the page is drawn again.
const handler: ComponentHandler<"components.overtime"> = defineComponent({
  ...page("components.overtime"),
  body: [
    form({
      id: "run",
      action: "/api/overtime/run",
      fields: [
        date({
          id: "weekStart",
          name: "Week start",
          value: "",
          required: true,
        }),
      ],
      submit: "Run",
      values: {},
    }),
  ],
});
export default handler;
