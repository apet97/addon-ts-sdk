import { once } from "node:events";
import { ClockifyAddon } from "@apet97/clockify-addon-sdk";
import { createNodeHttpAddonServer } from "@apet97/clockify-addon-sdk/adapters/node";
import { manifest, type Revision } from "./manifest.ts";
import { registerLifecycle, type Lifecycle, type Policy } from "./lifecycle.ts";
import { registerViews, type Build } from "./views.ts";
import { sha256 } from "./receipt.ts";
import type { Vault } from "./vault.ts";

export type Observed =
  | { kind: "manifest"; hash: string }
  | {
      kind: Lifecycle | "component" | "webhook";
      addonId: string;
      build: Build["id"];
    };

export async function listen(
  vault: Vault,
  policy: Policy,
  onEvent: (event: Observed) => void,
  port: number,
) {
  const original = manifest("original");
  const addon = new ClockifyAddon(original);
  const selection: { build: Build["id"]; revision: Revision } = {
    build: "A",
    revision: "original",
  };
  const locations = new Set<string>(original.components.map((c) => c.type));
  const manifests = { original, revision: manifest("revision") };
  addon.use(async (request, next) => {
    if (request.method === "GET" && request.path === "/manifest") {
      const body = manifests[selection.revision];
      onEvent({ kind: "manifest", hash: sha256(JSON.stringify(body)) });
      return {
        status: 200,
        headers: {
          "content-type": "application/json",
          "cache-control": "no-store",
        },
        body,
      };
    }
    return next(request);
  });
  registerLifecycle(addon, vault, policy, (kind, addonId) =>
    onEvent({ kind, addonId, build: selection.build }),
  );
  registerViews(addon, policy, vault, () => {
    const build = selection.build;
    return {
      id: build,
      receive: (type, addonId) =>
        onEvent({
          kind: locations.has(type) ? "component" : "webhook",
          addonId,
          build,
        }),
    };
  });
  const server = createNodeHttpAddonServer(addon);
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  if (!addr || typeof addr === "string" || addr.address !== "127.0.0.1")
    throw new Error("Expected a loopback listener");
  return {
    port: addr.port,
    selection,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((e) => (e ? reject(e) : resolve())),
      ),
  };
}
