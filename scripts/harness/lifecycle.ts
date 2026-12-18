import {
  type ClockifyAddon,
  type ClockifyAddonClaims,
  type ClockifySignatureParser,
  verifyClockifyToken,
  resolveClockifyApiBaseUrl,
} from "@apet97/clockify-addon-sdk";
import { serviceOrigins } from "@apet97/clockify-addon-sdk/clockify115";
import type { manifest } from "./manifest.ts";
import type { Vault } from "./vault.ts";

export const parentOrigin = "https://developer.clockify.me";
export type Router = ClockifyAddon<ReturnType<typeof manifest>>;
export type Policy = {
  parser: ClockifySignatureParser;
  expectedWorkspaceId: string;
};
export type Lifecycle = ReturnType<
  typeof manifest
>["lifecycle"][number]["type"];

export function developerApi(claims: ClockifyAddonClaims, policy: Policy) {
  const { backendUrl, workspaceId, reportsUrl, ptoUrl } = claims;
  if (!backendUrl || !reportsUrl || workspaceId !== policy.expectedWorkspaceId)
    return;
  try {
    return serviceOrigins(
      { workspaceId, backendUrl, reportsUrl, ptoUrl, parentOrigin },
      { developer: true, developerWorkspaceId: policy.expectedWorkspaceId },
    ).api;
  } catch {
    return;
  }
}

export function registerLifecycle(
  addon: Router,
  vault: Vault,
  policy: Policy,
  accept: (kind: Lifecycle, addonId: string) => void,
) {
  const { installations, settings } = vault;
  const { lifecycle } = addon.getManifest();
  const hook = <T extends Lifecycle>(type: T) => ({
    type,
    path: lifecycle.find((event) => event.type === type)!.path,
  });
  const accepted = (kind: Lifecycle, addonId: string) => {
    accept(kind, addonId);
    return { status: 204 };
  };
  const unauthorized = { status: 401 };
  addon.registerVerifiedLifecycle(
    hook("INSTALLED"),
    policy,
    async (_req, payload) => {
      const {
        workspaceId,
        addonId,
        addonUserId,
        asUser,
        apiUrl,
        authToken,
        webhooks,
      } = payload;
      const result = await verifyClockifyToken(policy.parser, authToken, {
        expectedWorkspaceId: policy.expectedWorkspaceId,
        expectedAddonId: addonId,
      });
      if (
        !result.ok ||
        (result.claims.user !== undefined && result.claims.user !== addonUserId)
      )
        return unauthorized;
      const api = developerApi(result.claims, policy);
      if (!api || resolveClockifyApiBaseUrl({ apiUrl }) !== api)
        return unauthorized;
      const prior = await installations.load(workspaceId, addonId);
      const installedAt =
        prior?.authToken === authToken
          ? prior.installedAt
          : Math.max(Date.now(), (prior?.installedAt ?? 0) + 1);
      await installations.save({
        workspaceId,
        addonId,
        addonUserId,
        asUser,
        apiUrl,
        authToken,
        webhooks,
        backendUrl: result.claims.backendUrl,
        installedAt,
      });
      const saved = await installations.load(workspaceId, addonId);
      if (
        saved?.authToken !== authToken ||
        saved.webhooks?.length !== webhooks?.length ||
        webhooks?.some(
          (item, i) => saved.webhooks?.[i]?.authToken !== item.authToken,
        )
      )
        return { status: 500 };
      return accepted("INSTALLED", addonId);
    },
  );
  addon.registerVerifiedLifecycle(
    hook("STATUS_CHANGED"),
    policy,
    async (_req, { workspaceId, addonId, status }) =>
      (await vault.setStatus(workspaceId, addonId, status))
        ? accepted("STATUS_CHANGED", addonId)
        : unauthorized,
  );
  addon.registerVerifiedLifecycle(
    hook("SETTINGS_UPDATED"),
    policy,
    async (_req, payload) => {
      const { workspaceId, addonId } = payload;
      const current = await settings.load(workspaceId, addonId);
      if (!current) return unauthorized;
      const [item] = payload.settings;
      if (
        payload.settings.length !== 1 ||
        item.id !== "details" ||
        typeof item.value !== "boolean"
      )
        return { status: 400 };
      const result = await settings.save({
        workspaceId,
        addonId,
        expectedGeneration: current.generation,
        expectedRevision: current.revision,
        values: { details: item.value },
      });
      return result.ok
        ? accepted("SETTINGS_UPDATED", addonId)
        : { status: 409 };
    },
  );
  addon.registerVerifiedLifecycle(
    hook("DELETED"),
    policy,
    async (_req, { workspaceId, addonId }) => {
      await installations.delete({ workspaceId, addonId });
      return accepted("DELETED", addonId);
    },
  );
}
