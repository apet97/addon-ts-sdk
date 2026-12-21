import type { ComponentHandler } from "../generated/handlers.js";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import { page } from "../generated/pages.js";
const handler: ComponentHandler<"components.day"> = defineComponent(
  page("components.day"),
);
export default handler;
