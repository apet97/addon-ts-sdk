import {
  type Addon,
  ClockifyAddon,
  ClockifyComponent,
  ClockifyManifest,
  createClockifyComponentHtmlResponse,
  createClockifySignatureParser,
  isClockifyWorkspaceAdmin,
  withClockifyVerifiedComponentRequest,
} from "../../src";
import { handleFetchRequest } from "../../src/adapters/fetch";

export function createFetchBasicAddon(
  parentOrigin?: string,
  parser = createClockifySignatureParser("fetch-basic-addon"),
): ClockifyAddon<ClockifyManifest<"1.5">> {
  const manifest = ClockifyManifest.v1_5Builder()
    .key("fetch-basic-addon")
    .name("Fetch Basic Add-on")
    .baseUrl("https://example.com/addon")
    .requireBasicPlan()
    .build();

  const addon = new ClockifyAddon(manifest);
  addon.registerComponent(
    ClockifyComponent.v1_5Builder()
      .activityTab()
      .allowAdmins()
      .path("/component")
      .label("Fetch component")
      .build(),
    withClockifyVerifiedComponentRequest(parser, (_request, claims) => {
      if (!isClockifyWorkspaceAdmin(claims)) return { status: 403 };
      if (!parentOrigin) return { status: 503 };
      return createClockifyComponentHtmlResponse("<html><body>Hello from Fetch.</body></html>", {
        parentOrigin,
      });
    }),
  );
  return addon;
}

export function handleFetchBasicRequest(
  addon: Addon<unknown>,
  request: Request,
): Promise<Response> {
  return handleFetchRequest(addon, request);
}
