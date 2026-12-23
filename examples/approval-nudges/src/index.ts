import { worker } from "@apet97/clockify-addon-sdk/runtime/worker";
import { addon } from "./generated/addon.js";
import { env } from "cloudflare:workers";
import { tokenCodec } from "./generated/codec.js";
export default worker(addon, {
  codec: () => tokenCodec(Reflect.get(env, "ADDON_KEY")),
});
