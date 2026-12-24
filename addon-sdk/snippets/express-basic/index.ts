import type { IncomingMessage } from "node:http";
import express from "express";
import {
  ClockifyAddon,
  createClockifySignatureParser,
  withClockifyVerifiedComponentRequest,
  createClockifyComponentHtmlResponse,
  isClockifyWorkspaceAdmin,
  ClockifyManifest,
  ClockifyComponent,
} from "../../src";
import { createExpressAddonHandler } from "../../src/adapters/express";

const manifest = ClockifyManifest.v1_4Builder()
  .key("express-addon")
  .name("Express Addon Example")
  .baseUrl("https://example.com/addon")
  .requireProPlan()
  .build();

const addon = new ClockifyAddon(manifest);

const parser = createClockifySignatureParser(manifest.key);
const parentOrigin = process.env.CLOCKIFY_PARENT_ORIGIN;
addon.registerComponent(
  ClockifyComponent.v1_4Builder()
    .activityTab()
    .allowAdmins()
    .path("/tab")
    .label("My Express Tab")
    .build(),
  withClockifyVerifiedComponentRequest(parser, (_request, claims) => {
    if (!isClockifyWorkspaceAdmin(claims)) return { status: 403 };
    if (!parentOrigin) return { status: 503 };
    return createClockifyComponentHtmlResponse("<h1>Welcome to the Express Component!</h1>", {
      parentOrigin,
    });
  }),
);

/** The sender of an incoming call signs these bytes. */
const keepBytes = (req: IncomingMessage & { rawBody?: Buffer }, _res: unknown, bytes: Buffer) => {
  req.rawBody = bytes;
};

const app = express();
app.use(express.json({ limit: "1mb", verify: keepBytes }));
// A Slack command and many forms are not JSON. The add-on reads their text.
app.use(express.text({ limit: "1mb", verify: keepBytes, type: () => true }));

app.use(createExpressAddonHandler(addon));

app.listen(3000, () => {
  console.log("Express addon server listening on http://localhost:3000");
});
