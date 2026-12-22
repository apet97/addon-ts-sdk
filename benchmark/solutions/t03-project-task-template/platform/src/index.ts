import { randomBytes } from "node:crypto";
import { serve } from "@apet97/clockify-addon-sdk/runtime/node";
import { addon } from "./generated/addon.js";

import { tokenCodec } from "./generated/codec.js";

// The benchmark twin signs with its own key and serves Clockify on a loopback origin.
const local = process.env.CLOCKIFY_LOCAL_ORIGIN;
await serve(addon, {
  codec: tokenCodec(
    process.env.ADDON_KEY ?? randomBytes(32).toString("base64"),
  ),
  databasePath: process.env.DATA_DIR
    ? `${process.env.DATA_DIR}/addon.sqlite`
    : undefined,
  ...(local && {
    publicKey: process.env.CLOCKIFY_PUBLIC_KEY,
    localEmulatorOrigin: local,
    developer: true,
  }),
});
