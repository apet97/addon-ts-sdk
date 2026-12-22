import type { ComponentHandler } from "../generated/handlers.js";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import { text } from "@apet97/clockify-addon-sdk/define";
import { form } from "@apet97/clockify-addon-sdk/ui/blocks";
import { page } from "../generated/pages.js";
// Each form calls an action that has no generated button. After a success the page is drawn again.
const handler: ComponentHandler<"components.tags"> = defineComponent({
  ...page("components.tags"),
  body: [
    form({
      id: "archiveTag",
      action: "/api/archive-tag",
      fields: [text({ id: "name", name: "Name", value: "", required: true })],
      submit: "Archive tag",
      values: {},
    }),
  ],
});
export default handler;
