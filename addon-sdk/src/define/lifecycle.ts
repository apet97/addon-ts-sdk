import type { ClockifyAddon } from "../clockify/clockify-addon";
import type { ClockifyLifecycleMatchedClaims } from "../clockify/clockify-lifecycle";
import { verifyClockifyToken } from "../clockify/clockify-request-verifiers";
import { resolveClockifyApiBaseUrl } from "../clockify/clockify-request-wire";
import type { AddonPlan } from "./compile";
import {
  continuation,
  InstallationRemoved,
  statusOf,
  type ContextRequest,
  type Services,
} from "./context";
import { inTime, type SentWrites } from "./failures";
import { requestTime } from "./request-time";
import { json, response } from "./responses";
import type { InstalledContext, LifecycleContext } from "./definition";
import type { Result } from "./handlers";
import type { Passed } from "./outside";
import type { OperationList, Uses } from "./policy";
import { assertNever } from "../shared/assert-never";
import { settingsChange, settingValues, type Values } from "./settings";
import { upgradeInstallation } from "./kit";
import { KIT_COLLECTIONS } from "./kit-collections";
import { reportAddonError } from "../shared/addon";
import { AddonStorageError } from "../shared/errors";

export type Router = ClockifyAddon<AddonPlan["manifest"]>;

type Callback<P> = (context: Passed<LifecycleContext<P, Uses>>) => Result;

export function registerLifecycle(router: Router, services: Services) {
  const { definition, plan, stores, verification, env, verifyOrigins, context, kit, observe } =
    services;
  const { installations, settings, db } = stores;
  const { outside, variables } = services;
  const { managed } = plan;
  const now = env.now ?? Date.now;

  /** What the context of a hook needs, and how its handler runs in the time that Clockify waits. */
  function hookOf(event: string, request: ContextRequest) {
    const time = requestTime("lifecycle", request);
    const writes: SentWrites = { count: 0, saved: 0 };
    const run = (handler: () => Result) =>
      inTime(
        event,
        time,
        () => response(handler()),
        (error) => reportAddonError(services.onError, error, { source: "router", request }),
        writes,
      );
    return { time, writes, run };
  }

  async function invoke<P>(
    event: string,
    hook: Callback<P> | (OperationList & { handler: Callback<P> }) | undefined,
    request: ContextRequest,
    claims: ClockifyLifecycleMatchedClaims,
    payload: P,
    accepted?: { values?: Values; generation: string },
  ) {
    const { workspaceId, addonId } = claims;
    if (!hook) {
      // The context of a handler does this too: a set-up that stopped with a disabled add-on starts when it is enabled.
      void services.resumeSetup({ workspaceId, addonId }, request[continuation]);
      return { status: 204 };
    }
    const handler = typeof hook === "function" ? hook : hook.handler;
    const status =
      accepted && (() => installations.getStatus(workspaceId, addonId, accepted.generation));
    const { time, writes, run } = hookOf(event, request);
    const ctx = await context(request, claims, typeof hook === "function" ? {} : hook, {
      time,
      writes,
      acceptedSettings: accepted?.values,
      generation: accepted?.generation,
      writeFence:
        status &&
        (async () => {
          if (!(await status()))
            throw new InstallationRemoved(
              "The installation that accepted these settings was removed.",
            );
        }),
    });
    if (status && !(await status())) return { status: 409 };
    return run(() => handler({ ...ctx, payload } as Parameters<typeof handler>[0]));
  }

  /**
   * Run the handler without a Clockify client, or start the declared job. The job's name is its subject ID: when
   * Clockify sends INSTALLED again, or a schedule starts the same job, one run is open at a time.
   */
  async function installed(
    request: ContextRequest,
    claims: ClockifyLifecycleMatchedClaims,
    payload: InstalledContext["payload"],
  ) {
    const hook = definition.onInstalled;
    if (!hook) return { status: 204 };
    if (typeof hook === "function" || hook.handler) {
      const handler = typeof hook === "function" ? hook : hook.handler;
      const { clockify: _refused, ...ctx } = await context(request, claims, {});
      return hookOf("INSTALLED", request).run(() =>
        handler({ ...ctx, payload } as Parameters<typeof handler>[0]),
      );
    }
    const { workspaceId, addonId } = claims;
    await services.startSetup({ workspaceId, addonId }, request[continuation]);
    return { status: 204 };
  }

  const upgrade = (workspaceId: string, addonId: string) =>
    upgradeInstallation(
      kit,
      definition.installMigrations,
      db,
      workspaceId,
      addonId,
      (version, outcome) => observe({ type: "migration", workspaceId, version, outcome }),
    );

  const register: Router["registerVerifiedLifecycle"] = (event, options, handler) =>
    router.registerVerifiedLifecycle(event, options, async (request, payload, claims, context) => {
      const observed = (status: number) =>
        observe({
          type: "lifecycle",
          workspaceId: claims.workspaceId,
          lifecycle: event.type,
          status,
        });
      try {
        const result = await handler(request, payload, claims, context);
        observed(result.status ?? 200);
        return result;
      } catch (error) {
        observed(statusOf(error));
        throw error;
      }
    });

  for (const { type, path } of plan.manifest.lifecycle!) {
    switch (type) {
      case "INSTALLED":
        register({ type, path }, verification, async (request, payload, claims) => {
          if (claims.sub !== definition.key) return { status: 401 };
          const { workspaceId, addonId, authToken, addonUserId, apiUrl, asUser, webhooks } =
            payload;
          const credential = await verifyClockifyToken(verification.parser, authToken, {
            expectedWorkspaceId: workspaceId,
            expectedAddonId: addonId,
          });
          if (
            !credential.ok ||
            (credential.claims.user !== undefined && credential.claims.user !== addonUserId)
          )
            return { status: 401 };
          const origins = verifyOrigins(credential.claims, request);
          if (!origins || resolveClockifyApiBaseUrl({ apiUrl }) !== origins.api)
            return { status: 401 };
          // A new installation must not see rows that an earlier, failed uninstall left behind.
          await kit.sweep(workspaceId, addonId);
          await installations.save({
            workspaceId,
            addonId,
            authToken,
            addonUserId,
            apiUrl,
            asUser,
            backendUrl: credential.claims.backendUrl,
            installedAt: now(),
            ...(webhooks && { webhooks }),
          });
          if (managed) {
            const current = await settings.load(workspaceId, addonId);
            if (!current) return { status: 401 };
            if (current.revision === 0) {
              const saved = await settings.save({
                workspaceId,
                addonId,
                expectedGeneration: current.generation,
                expectedRevision: 0,
                values: settingValues(managed).values,
              });
              if (!saved.ok && saved.reason === "missing-installation") return { status: 401 };
            }
          }
          await upgrade(workspaceId, addonId);
          return installed(request, claims, payload);
        });
        break;
      case "DELETED":
        register({ type, path }, verification, async (request, payload, claims) => {
          if (claims.sub !== definition.key) return { status: 401 };
          const { workspaceId, addonId } = claims;
          await installations.delete({ workspaceId, addonId });
          const purge = async () => {
            try {
              observe({
                type: "uninstall",
                workspaceId,
                removedRows: await kit.purge(workspaceId, addonId),
              });
              return true;
            } catch (error) {
              reportAddonError(services.onError, error, { source: "storage", request });
              return false;
            }
          };
          const purged = await purge();
          const result = await response(
            definition.onDeleted?.({
              workspaceId,
              addonId,
              claims,
              payload,
              db,
              outside,
              variables,
            }),
          );
          // onDeleted may have removed the rows that blocked the purge. If data still remains, answer
          // 500 so the failure is visible and a redelivery purges again; startup and the next
          // INSTALLED of this workspace also delete it.
          if (!purged && !(await purge())) return { status: 500, body: "Internal Server Error" };
          return result;
        });
        break;
      case "STATUS_CHANGED":
        register({ type, path }, verification, async (request, payload, claims) => {
          if (claims.sub !== definition.key) return { status: 401 };
          if (!(await installations.setStatus(claims.workspaceId, claims.addonId, payload.status)))
            return { status: 401 };
          return invoke(type, definition.onStatusChanged, request, claims, payload);
        });
        break;
      case "SETTINGS_UPDATED":
        register({ type, path }, verification, async (request, payload, claims) => {
          if (claims.sub !== definition.key) return { status: 401 };
          const { workspaceId, addonId } = claims;
          const current = await settings.load(workspaceId, addonId);
          if (!current) return { status: 401 };
          if (!managed)
            return invoke(type, definition.onSettingsUpdated, request, claims, payload, {
              generation: current.generation,
            });
          const { changed, refused, problem, values, stored } = settingsChange(
            managed,
            current.values,
            payload.settings,
          );
          if (refused.length) {
            const message = `Workspace ${workspaceId} sent settings that the add-on refused, so none of them changed. ${refused.join(" ")}`;
            const error = new AddonStorageError(message);
            reportAddonError(services.onError, error, { source: "router", request });
            return problem
              ? response(json({ error: `${problem} The add-on keeps its earlier settings.` }, 400))
              : { status: 400 };
          }
          const result = await settings.save({
            workspaceId,
            addonId,
            values: stored,
            expectedGeneration: current.generation,
            expectedRevision: current.revision,
          });
          if (!result.ok) return { status: result.reason === "revision-conflict" ? 409 : 401 };
          // The owner has heard of the old value only. A later update may not take the new one either.
          const heard = kit.own(workspaceId, addonId, current.generation);
          try {
            for (const id of changed) await heard.delete(KIT_COLLECTIONS.unfitSettings, id);
          } catch (error) {
            // Another installation has taken the place of the one that saved. What the kit remembers is about its settings.
            if (error instanceof InstallationRemoved) return { status: 409 };
            throw error;
          }
          return invoke(type, definition.onSettingsUpdated, request, claims, payload, {
            values,
            generation: current.generation,
          });
        });
        break;
      default:
        assertNever(type);
    }
  }
}
