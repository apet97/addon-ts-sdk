import {
  ClockifyAddon,
  createClockifySignatureParser,
  withClockifyVerifiedComponentRequest,
  createClockifyComponentHtmlResponse,
  isClockifyWorkspaceAdmin,
  ClockifyManifest,
} from "../../src";
import { createNodeHttpAddonServer } from "../../src/adapters/node-http";

const manifest = ClockifyManifest.v1_4Builder()
  .key("custom-settings-addon")
  .name("Custom Settings Example")
  .baseUrl("https://example.com/addon")
  .requireBasicPlan()
  .build();

const addon = new ClockifyAddon(manifest);

const parser = createClockifySignatureParser(manifest.key);
const parentOrigin = process.env.CLOCKIFY_PARENT_ORIGIN;
addon.registerCustomSettings(
  "/settings/custom",
  withClockifyVerifiedComponentRequest(parser, (_request, claims) => {
    if (!isClockifyWorkspaceAdmin(claims)) return { status: 403 };
    if (!parentOrigin) return { status: 503 };
    return createClockifyComponentHtmlResponse("<h1>Custom settings</h1>", { parentOrigin });
  }),
);

const server = createNodeHttpAddonServer(addon);

server.listen(3000, () => {
  console.log("Custom settings addon server listening on http://localhost:3000");
});
