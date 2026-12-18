import {
  createClockifyComponentHtmlResponse,
  finalizeClockifyAddon,
} from "@apet97/clockify-addon-sdk";
import {
  developerApi,
  parentOrigin,
  type Policy,
  type Router,
} from "./lifecycle.ts";
import type { Vault } from "./vault.ts";

type Descriptor = ReturnType<Router["getManifest"]>;
export type View = Descriptor["components"][number]["type"];
export type Hook = Descriptor["webhooks"][number]["event"];
export type Build = {
  id: "A" | "B";
  receive: (kind: View | Hook, addonId: string) => void;
};

export function registerViews(
  addon: Router,
  policy: Policy,
  vault: Vault,
  active: () => Build,
) {
  const { baseUrl, components, webhooks, iconPath } = addon.getManifest();
  const { expectedWorkspaceId: workspace } = policy;
  const allowed = async (addonId: string) =>
    (await vault.getStatus(workspace, addonId)) === "ACTIVE";
  addon.registerHandler(iconPath, "GET", () => ({
    status: 200,
    headers: {
      "content-type": "image/svg+xml",
      "x-content-type-options": "nosniff",
    },
    body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#145d61"/><path d="m7 16 6 6 12-13" fill="none" stroke="white" stroke-width="3"/></svg>',
  }));
  for (const component of components) {
    addon.registerVerifiedComponent(
      component,
      policy,
      async (_request, claims) => {
        if (
          !claims.addonId ||
          !developerApi(claims, policy) ||
          !(await allowed(claims.addonId))
        )
          return { status: 401 };
        const current = await vault.settings.load(workspace, claims.addonId);
        if (!current) return { status: 401 };
        const build = active();
        build.receive(component.type, claims.addonId);
        const details =
          current.values.details === false
            ? ""
            : "<p>Build " + build.id + " · " + component.type + "</p>";
        return createClockifyComponentHtmlResponse(
          '<!doctype html><html lang="en"><meta charset="utf-8"><title>Platform checks</title><main><h1>Platform checks</h1><p>Developer workspace verified.</p>' +
            details +
            "</main></html>",
          { parentOrigin },
        );
      },
    );
  }
  for (const hook of webhooks) {
    addon.registerVerifiedWebhook(
      hook,
      { ...policy, installationStore: vault.installations, baseUrl },
      async (_request, claims) => {
        if (!claims.addonId || !(await allowed(claims.addonId)))
          return { status: 401 };
        active().receive(hook.event, claims.addonId);
        return { status: 204 };
      },
    );
  }
  finalizeClockifyAddon(addon);
}
