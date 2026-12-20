import type { ClockifyWebhookEvent } from "@apet97/clockify115-sdk/webhook-events";
import { createClockifyInstallationWebhookTokenLookup } from "../clockify/clockify-installation-store";
import { verifyClockifyWebhookRequest } from "../clockify/clockify-request-verifiers";
import { ClockifyHeaders, getClockifyHeaderValues } from "../clockify/clockify-request-wire";
import { runClockifyIdempotentWebhook } from "../clockify/clockify-webhook-idempotency";
import { addon } from "../generated/behavior-policy";
import { reportAddonError } from "../shared/addon";
import type { AddonResponse } from "../shared/response";
import { WebhookLeaseExpiredError, type ReconcileLeaseInput } from "../stores/schema";
import type { Subscription } from "./compile";
import type { Services } from "./context";
import { response } from "./responses";
import type { Router } from "./lifecycle";
import type { ClockifyLifecycleMatchedClaims } from "../clockify/clockify-lifecycle";
import type { AddonRequest } from "../shared/request";
import type { JsonValue } from "./common";
import type { AddonStores } from "./storage";

function entity(payload: ClockifyWebhookEvent) {
  // Recorded expense and assignment deliveries name the record by id; older shapes used these fields.
  if ("expenseId" in payload && payload.expenseId) return payload.expenseId;
  if ("assignmentId" in payload && payload.assignmentId) return payload.assignmentId;
  if ("modifiedEntity" in payload) return payload.modifiedEntity.targetId;
  if ("id" in payload && payload.id) return payload.id;
  return "userId" in payload ? payload.userId : payload.event;
}

export const MAX_RECONCILE_PASSES = addon.webhookReconcile;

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
    if (next === "idle") {
      if (failure) throw failure.error;
      return result;
    }
    if (failure) report(failure.error);
    else if (result.status === 429 || (result.status ?? 200) >= 500)
      report(new Error(`Reconciliation pass returned HTTP ${result.status}.`));
    if (next === "lost") return { status: 503 };
  }
  return { status: 503 };
}

export interface ReplayOutcome {
  readonly id: string;
  readonly event: string;
  /** `done` removed the failure. `failed` kept it for a later replay. `skipped` kept it because the installation is not active or the route is gone. */
  readonly outcome: "done" | "failed" | "skipped";
  readonly status?: number;
}

type Claims = ClockifyLifecycleMatchedClaims;

export function registerWebhooks(router: Router, services: Services) {
  const { plan, env, verification, stores, context, onError, kit, observe } = services;
  const { installations, reconcileLeases } = stores;
  const leaseMs = env.webhookLeaseMs ?? addon.webhookLease;
  const isActive = async (workspaceId: string, addonId: string) =>
    (await installations.getStatus(workspaceId, addonId)) === "ACTIVE";
  const byPath = new Map<string, Map<string, Subscription>>();
  for (const subscription of plan.subscriptions) {
    const { path, event } = subscription;
    const events = byPath.get(path) ?? new Map<string, Subscription>();
    events.set(event, subscription);
    byPath.set(path, events);
  }

  /** Run one verified delivery through deduplication or reconciliation. */
  async function dispatch(
    request: AddonRequest,
    claims: Claims,
    target: Subscription,
    payload: ClockifyWebhookEvent,
  ): Promise<{ response: AddonResponse; duplicate: boolean }> {
    const { workspaceId, addonId } = claims;
    const { event, spec, path } = target;
    const mode = spec.mode ?? "reconcile";
    const select = spec.key ?? spec.coalesceKey ?? entity;
    const part = select(payload, claims);
    if (typeof part !== "string" || !part.trim())
      return { response: { status: 400 }, duplicate: false };
    const key = JSON.stringify([mode, path, event, part]);
    let trailing = false;
    async function work() {
      if (trailing && !(await isActive(workspaceId, addonId))) return { status: 403 };
      trailing = true;
      const ctx = await context(request, claims, spec);
      return response(
        spec.handler({ ...ctx, event, payload } as Parameters<typeof spec.handler>[0]),
      );
    }
    if (mode === "once") {
      const delivery = await runClockifyIdempotentWebhook(
        reconcileLeases.once(workspaceId, addonId),
        { key, leaseMs, distinguishInProgress: true },
        work,
      ).catch(expiredLease);
      if (delivery === "expired") return { response: { status: 503 }, duplicate: false };
      return delivery.status === "completed"
        ? { response: delivery.value, duplicate: false }
        : {
            response: { status: delivery.duplicateReason === "in_progress" ? 202 : 204 },
            duplicate: true,
          };
    }
    return {
      response: await reconcile(
        reconcileLeases,
        { workspaceId, addonId, key, owner: crypto.randomUUID(), leaseMs },
        work,
        (error) => reportAddonError(onError, error, { source: "router", request }),
      ),
      duplicate: false,
    };
  }

  /** Dispatch, keep a failed delivery for replay and observe the outcome. */
  async function deliver(
    request: AddonRequest,
    claims: Claims,
    target: Subscription,
    payload: ClockifyWebhookEvent,
    replayed?: string,
  ): Promise<AddonResponse> {
    const { workspaceId, addonId } = claims;
    const { event, path } = target;
    // A failure is kept for the installation that received the delivery, never for a later reinstall.
    const generation = (await stores.settings.load(workspaceId, addonId))?.generation ?? "";
    const failed = async (error: string) => {
      if (replayed) await kit.retried(workspaceId, addonId, replayed, error);
      else
        await kit.recordFailure(
          workspaceId,
          addonId,
          { path, event, payload: { claims, payload } as unknown as JsonValue, error },
          generation,
        );
    };
    let result: { response: AddonResponse; duplicate: boolean };
    try {
      result = await dispatch(request, claims, target, payload);
    } catch (error) {
      await failed(error instanceof Error ? error.name : "Error").catch((cause: unknown) =>
        reportAddonError(onError, cause, { source: "storage" }),
      );
      observe({ type: "webhook", workspaceId, event, outcome: "failed", status: 500 });
      throw error;
    }
    const status = result.response.status ?? 200;
    const failure = status >= 500;
    if (failure) await failed("HTTP " + status);
    else if (replayed) await kit.retried(workspaceId, addonId, replayed, "done");
    observe({
      type: "webhook",
      workspaceId,
      event,
      outcome: failure
        ? "failed"
        : result.duplicate
          ? "duplicate"
          : replayed
            ? "replayed"
            : "handled",
      status,
    });
    return result.response;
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
      const { event } = target;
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
      if (!(await isActive(workspaceId, addonId))) return { status: 403 };
      const decode =
        env.decodeWebhookPayload ??
        (await import("@apet97/clockify115-sdk/webhook-codecs")).decodeWebhookPayload;
      const decoded = decode(event, request.body, { workspaceId });
      if (!decoded.ok) return { status: decoded.reason === "invalid-payload" ? 400 : 401 };
      if (decoded.event !== event) return { status: 401 };
      const payload = { ...decoded.payload, event } as ClockifyWebhookEvent;
      return deliver(request, claims, target, payload);
    });
  }

  /** Run each kept failure of one installation again, through the same deduplication. */
  return async function replay(workspaceId: string, addonId: string): Promise<ReplayOutcome[]> {
    const outcomes: ReplayOutcome[] = [];
    for (const failure of await kit.failures(workspaceId, addonId)) {
      const target = byPath.get(failure.path)?.get(failure.event);
      const stored = failure.payload as unknown as {
        claims: Claims;
        payload: ClockifyWebhookEvent;
      };
      if (!target || !(await isActive(workspaceId, addonId))) {
        outcomes.push({ id: failure.id, event: failure.event, outcome: "skipped" });
        continue;
      }
      const request: AddonRequest = {
        method: "POST",
        path: failure.path,
        headers: {},
        body: stored.payload,
      };
      try {
        const answer = await deliver(request, stored.claims, target, stored.payload, failure.id);
        const status = answer.status ?? 200;
        outcomes.push({
          id: failure.id,
          event: failure.event,
          outcome: status >= 500 ? "failed" : "done",
          status,
        });
      } catch {
        outcomes.push({ id: failure.id, event: failure.event, outcome: "failed" });
      }
    }
    return outcomes;
  };
}
