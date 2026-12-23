import { serve } from "@apet97/clockify-addon-sdk/runtime/node";
import { addon } from "./generated/addon.js";

import { tokenCodec } from "./generated/codec.js";
await serve(addon, { codec: () => tokenCodec(process.env.ADDON_KEY) });
