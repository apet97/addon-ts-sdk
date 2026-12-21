import type { ComponentHandler } from "../generated/handlers.js";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import { page } from "../generated/pages.js";
const handler: ComponentHandler<"components.overtime"> = defineComponent(
  page("components.overtime"),
);
export default handler;
