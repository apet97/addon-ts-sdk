import type { ClockifyWebhookEvent } from "@apet97/clockify115-sdk/webhook-events";
import { createClockifyInstallationWebhookTokenLookup } from "../clockify/clockify-installation-store";
import { verifyClockifyWebhookRequest } from "../clockify/clockify-request-verifiers";
import { ClockifyHeaders, getClockifyHeaderValues } from "../clockify/clockify-request-wire";
import { runClockifyIdempotentWebhook } from "../clockify/clockify-webhook-idempotency";
import { reportAddonError } from "../shared/addon";
import type { AddonResponse } from "../shared/response";
import { WebhookLeaseExpiredError, type ReconcileLeaseInput } from "../stores/schema";
import type { Subscription } from "./compile";
import type { Services } from "./context";
import { response } from "./responses";
import type { Router } from "./lifecycle";
import type { AddonStores } from "./storage";

function entity(payload: ClockifyWebhookEvent) {
  if ("expenseId" in payload) return payload.expenseId;
  if ("assignmentId" in payload) return payload.assignmentId;
  if ("modifiedEntity" in payload) return payload.modifiedEntity.targetId;
  if ("id" in payload && payload.id) return payload.id;
  return "userId" in payload ? payload.userId : payload.event;
}

export const MAX_RECONCILE_PASSES = 3;

function expiredLease(error: unknown) {
  if (error instanceof WebhookLeaseExpiredError) return "expired" as const;
  throw error;
}

export async function reconcile(
  leases: AddonStores["reconcileLeases"],
  lease: ReconcileLeaseInput,
  work: () => Promise<AddonResponse>,
  report: (error: unknown) => void,
): Promise<AddonResponse> {
  const state = await leases.startReconcile(lease).catch(expiredLease);
  if (state === "expired") return { status: 503 };
  if (state !== "acquired") return { status: state === "dirty" ? 202 : 401 };
  for (let pass = 1; pass <= MAX_RECONCILE_PASSES; pass++) {
    let failure: { error: unknown } | undefined;
    let result: AddonResponse = {};
    try {
      result = await work();
    } catch (error) {
      failure = { error };
    }
    const next = await leases
      .finishReconcile(lease, pass === MAX_RECONCILE_PASSES)
      .catch((error: unknown) => {
        if (failure) report(failure.error);
        throw error;
      });
    if (next === "again") {
      if (failure) report(failure.error);
      else if (result.status === 429 || (result.status ?? 200) >= 500)
        report(new Error(`Reconciliation pass returned HTTP ${result.status}.`));
      continue;
    }
    if (next === "lost") {
      if (failure) report(failure.error);
      return { status: 503 };
    }
    if (failure) throw failure.error;
    return result;
  }
  return { status: 503 };
}

export function registerWebhooks(router: Router, services: Services) {
  const { plan, env, verification, stores, context, onError } = services;
  const { installations, reconcileLeases } = stores;
  const leaseMs = env.webhookLeaseMs ?? 60_000;
  const byPath = new Map<string, Map<string, Subscription>>();
  for (const subscription of plan.subscriptions) {
    const { path, event } = subscription;
    const events = byPath.get(path) ?? new Map<string, Subscription>();
    events.set(event, subscription);
    byPath.set(path, events);
  }
  for (const [path, events] of byPath) {
    const getExpectedWebhookAuthToken = createClockifyInstallationWebhookTokenLookup(
      installations,
      path,
    );
    router.registerHandler(path, "POST", async (request) => {
      const names = getClockifyHeaderValues(request.headers, ClockifyHeaders.WEBHOOK_EVENT_TYPE);
      const target = names.length === 1 && events.get(names[0]);
      if (!target) return { status: 401 };
      const { event, spec } = target;
      const result = await verifyClockifyWebhookRequest(verification.parser, request, {
        ...verification,
        expectedEventType: event,
        getExpectedWebhookAuthToken,
        onError,
      });
      if (!result.ok || result.claims.sub !== services.definition.key) return { status: 401 };
      const { workspaceId, addonId } = result.claims;
      if (!workspaceId || !addonId) return { status: 401 };
      const claims = { ...result.claims, workspaceId, addonId };
      const active = async () => (await installations.getStatus(workspaceId, addonId)) === "ACTIVE";
      if (!(await active())) return { status: 403 };
      const decode =
        env.decodeWebhookPayload ??
        (await import("@apet97/clockify115-sdk/webhook-codecs")).decodeWebhookPayload;
      const decoded = decode(event, request.body, { workspaceId });
      if (!decoded.ok) return { status: decoded.reason === "invalid-payload" ? 400 : 401 };
      if (decoded.event !== event) return { status: 401 };
      const payload = { ...decoded.payload, event } as ClockifyWebhookEvent;
      const mode = spec.mode ?? "reconcile";
      const select = spec.key ?? spec.coalesceKey ?? entity;
      const part = select(payload, claims);
      if (typeof part !== "string" || !part.trim()) return { status: 400 };
      const key = JSON.stringify([mode, path, event, part]);
      let trailing = false;
      async function work() {
        if (trailing && !(await active())) return { status: 403 };
        trailing = true;
        const ctx = await context(request, claims, spec);
        return response(spec.handler({ ...ctx, event, payload }));
      }
      if (mode === "once") {
        const delivery = await runClockifyIdempotentWebhook(
          reconcileLeases.once(workspaceId, addonId),
          { key, leaseMs, distinguishInProgress: true },
          work,
        ).catch(expiredLease);
        if (delivery === "expired") return { status: 503 };
        return delivery.status === "completed"
          ? delivery.value
          : { status: delivery.duplicateReason === "in_progress" ? 202 : 204 };
      }
      return reconcile(
        reconcileLeases,
        { workspaceId, addonId, key, owner: crypto.randomUUID(), leaseMs },
        work,
        (error) => reportAddonError(onError, error, { source: "router", request }),
      );
    });
  }
}
