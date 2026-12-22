import type { ComponentHandler } from "../generated/handlers.js";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import { text } from "@apet97/clockify-addon-sdk/define";
import { date, form } from "@apet97/clockify-addon-sdk/ui/blocks";
import { page } from "../generated/pages.js";
// Each form calls an action that has no generated button. After a success the page is drawn again.
const handler: ComponentHandler<"components.sweep"> = defineComponent({
  ...page("components.sweep"),
  body: [
    form({
      id: "start",
      action: "/api/billable-sweep",
      fields: [
        date({ id: "from", name: "From", value: "", required: true }),
        date({ id: "to", name: "To", value: "", required: true }),
        text({
          id: "userIds",
          name: "User ids, separated by commas",
          value: "",
          required: true,
        }),
      ],
      submit: "Start",
      values: {},
    }),
  ],
});
export default handler;
