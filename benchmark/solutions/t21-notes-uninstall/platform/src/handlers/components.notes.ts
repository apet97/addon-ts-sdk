import type { ComponentHandler } from "../generated/handlers.js";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import { text } from "@apet97/clockify-addon-sdk/define";
import { form } from "@apet97/clockify-addon-sdk/ui/blocks";
import { page } from "../generated/pages.js";
// Each form calls an action that has no generated button. After a success the page is drawn again.
const handler: ComponentHandler<"components.notes"> = defineComponent({
  ...page("components.notes"),
  body: [
    form({
      id: "addNote",
      action: "/api/notes",
      fields: [text({ id: "text", name: "Text", value: "", required: true })],
      submit: "Add note",
      values: {},
    }),
  ],
});
export default handler;
