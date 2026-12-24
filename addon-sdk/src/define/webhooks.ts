import type { ClockifyWebhookEvent } from "@apet97/clockify115-sdk/webhook-events";
import { createClockifyInstallationWebhookTokenLookup } from "../clockify/clockify-installation-store";
import { verifyClockifyWebhookRequest } from "../clockify/clockify-request-verifiers";
import { ClockifyHeaders, getClockifyHeaderValues } from "../clockify/clockify-request-wire";
import { runClockifyIdempotentWebhook } from "../clockify/clockify-webhook-idempotency";
import { addon } from "../generated/behavior-policy";
import { reportAddonError } from "../shared/addon";
import { once } from "../shared/once";
import type { AddonResponse } from "../shared/response";
import { WebhookLeaseExpiredError, type ReconcileLeaseInput } from "../stores/schema";
import type { Subscription } from "./compile";
import { continuation, type ContextRequest, type Services, type WaitUntil } from "./context";
import {
  accepted,
  deliveryId,
  recordOf,
  recordTurn,
  sendAgain,
  turnOwner,
  type Delivery,
  type Handled,
} from "./delivery-order";
import { inTime } from "./failures";
import { requestTime } from "./request-time";
import { response } from "./responses";
import type { Router } from "./lifecycle";
import type { AddonRequest } from "../shared/request";
import type { JsonValue } from "./common";
import type { AddonStores } from "./storage";

export const MAX_RECONCILE_PASSES = addon.webhookReconcile;

/**
 * How long a delivery that Clockify sent keeps the turn of its record, and its `once` key, when its process dies: twice
 * the time that its handler has (`requestTime`), and less than the 18 s after which Clockify sends a delivery again at
 * the earliest. So the second attempt finds the turn free. The third one comes 11 minutes later. A delivery that an
 * operator replays has no limit of time, and Clockify does not send it again, so it takes the longer lease.
 */
const DELIVERY_LEASE_MS = 15_000;

const loadCodecs = /* @__PURE__ */ once(() => import("@apet97/clockify115-sdk/webhook-codecs"));

function expiredLease(error: unknown) {
  if (error instanceof WebhookLeaseExpiredError) return "expired" as const;
  throw error;
}

export async function reconcile(
  leases: AddonStores["reconcileLeases"],
  lease: ReconcileLeaseInput,
  work: () => Promise<AddonResponse>,
  report: (error: unknown) => void,
  /** Store the delivery that finds the lease busy, so that the owner's next pass finds it. False when it must come again. */
  hold?: () => Promise<boolean>,
): Promise<AddonResponse> {
  const start = () => leases.startReconcile(lease).catch(expiredLease);
  let state = await start();
  if (state === "dirty" && hold) {
    if (!(await hold())) return sendAgain.response;
    // The owner may have finished before it was stored. The second start then takes the lease.
    state = await start();
  }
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
  /** `done` removed the failure. `failed` kept it for a later replay: the handler threw or did not answer 2xx. `skipped` kept it because the installation is not active or the route is gone. */
  readonly outcome: "done" | "failed" | "skipped";
  readonly status?: number;
}

/** The request of a delivery that the kit stored: its verified body without the original headers. */
const storedRequest = ({ path, payload }: Delivery, waitUntil?: WaitUntil): ContextRequest => ({
  method: "POST",
  path,
  headers: {},
  body: payload,
  ...(waitUntil && { [continuation]: waitUntil }),
});

/** A failed delivery as `failedWebhooks` lists it. */
const kept = (id: string, { at, path, event, claims, payload }: Delivery, error: string) => ({
  id,
  path,
  event,
  payload: { claims, payload } as unknown as JsonValue,
  error,
  failedAt: at,
});

export function registerWebhooks(router: Router, services: Services) {
  const { plan, env, verification, stores, context, onError, kit, observe, now } = services;
  const { installations, reconcileLeases } = stores;
  const isActive = async (workspaceId: string, addonId: string) =>
    (await installations.getStatus(workspaceId, addonId)) === "ACTIVE";
  const byPath = new Map<string, Map<string, Subscription>>();
  for (const subscription of plan.subscriptions) {
    const { path, event } = subscription;
    const events = byPath.get(path) ?? new Map<string, Subscription>();
    events.set(event, subscription);
    byPath.set(path, events);
  }

  /** Run one delivery when no other delivery about its record runs. `id` names it when Clockify sends it again. A replay has none. */
  async function dispatch(
    request: ContextRequest,
    target: Subscription,
    own: Delivery,
    generation: string,
    id?: string,
  ): Promise<Handled> {
    const { claims, payload, event, path } = own;
    const { workspaceId, addonId } = claims;
    const { spec } = target;
    const leaseMs =
      env.webhookLeaseMs ?? (id === undefined ? addon.webhookLease : DELIVERY_LEASE_MS);
    const select = spec.key ?? spec.coalesceKey;
    const chosen = select?.(payload, claims);
    if (select && (typeof chosen !== "string" || !chosen.trim()))
      return { response: { status: 400 }, duplicate: false };
    const once = spec.mode === "once";
    // The key of a reconciled webhook names what its deliveries are about. That of a once-only one names the delivery.
    const record = JSON.stringify(
      once || !select ? ["reconcile", "record", recordOf(payload)] : ["reconcile", "key", chosen],
    );
    const report = (error: unknown, delivery = own) =>
      reportAddonError(onError, error, {
        source: "router",
        request: delivery === own ? request : storedRequest(delivery),
      });

    async function handle(delivery: Delivery): Promise<Handled> {
      const { event, path, claims, payload } = delivery;
      const found = byPath.get(path)?.get(event);
      // The add-on changed since the delivery was stored and has no handler for it.
      if (!found) return { response: { status: 204 }, duplicate: false };
      const { spec } = found;
      async function work() {
        const time = requestTime("webhook", request);
        const ctx = await context(
          delivery === own ? request : { ...request, ...storedRequest(delivery) },
          claims,
          spec,
          { time },
        );
        const received = { event, payload, receivedAt: delivery.at };
        return inTime(
          event,
          time,
          () =>
            response(spec.handler({ ...ctx, ...received } as Parameters<typeof spec.handler>[0])),
          (error) => report(error, delivery),
        );
      }
      if (spec.mode !== "once") return { response: await work(), duplicate: false };
      const key = JSON.stringify(["once", path, event, spec.key(payload as never, claims)]);
      const result = await runClockifyIdempotentWebhook(
        reconcileLeases.once(workspaceId, addonId),
        { key, leaseMs, distinguishInProgress: true },
        work,
      ).catch(expiredLease);
      if (result === "expired") return { response: { status: 503 }, duplicate: false };
      if (result.status === "completed") return { response: result.value, duplicate: false };
      // The run that has the key can still fail or die, so only a completed one makes a repeat needless.
      return result.duplicateReason === "in_progress"
        ? sendAgain
        : { response: { status: 204 }, duplicate: true };
    }

    const lease = {
      workspaceId,
      addonId,
      key: record,
      owner: turnOwner(id),
      leaseMs,
    };
    const turn = await recordTurn({
      storage: kit.own(workspaceId, addonId, generation),
      record,
      slot: JSON.stringify([path, event, ...(once ? [chosen] : [])]),
      own,
      owner: lease.owner,
      holder: () => reconcileLeases.reconcileOwner(lease),
      mark: async () =>
        (await reconcileLeases.startReconcile(lease).catch(expiredLease)) !== "acquired",
      renew: async () => (await reconcileLeases.finishReconcile(lease)) === "again",
      now,
      handle,
      isActive: () => isActive(workspaceId, addonId),
      list: async (delivery, error) =>
        kit.recordFailure(
          workspaceId,
          addonId,
          kept(await deliveryId(delivery), delivery, error),
          generation,
        ),
      settle: async (delivery) =>
        kit.settleFailure(workspaceId, addonId, await deliveryId(delivery)),
      report,
    });
    const answer = await reconcile(reconcileLeases, lease, turn.pass, report, turn.hold);
    if (answer === sendAgain.response) return sendAgain;
    const handled = turn.answer();
    return {
      response: answer,
      duplicate: handled?.duplicate ?? false,
      sendAgain: handled && accepted(handled.response),
      waits: !handled,
    };
  }

  /** Dispatch, keep a failed delivery until an attempt succeeds, and observe the outcome. */
  async function deliver(
    request: AddonRequest,
    target: Subscription,
    arrived: Delivery,
    replayed?: string,
  ): Promise<AddonResponse> {
    const { workspaceId, addonId } = arrived.claims;
    const { event } = arrived;
    const id = replayed ?? (await deliveryId(arrived));
    const [installed, failedAt] = await Promise.all([
      stores.settings.load(workspaceId, addonId),
      kit.failedAt(workspaceId, addonId, id),
    ]);
    // A failure is kept for the installation that received the delivery, never for a later reinstall.
    const generation = installed?.generation ?? "";
    const delivery = { ...arrived, at: failedAt ?? arrived.at };
    const failed = (error: string) =>
      kit.recordFailure(workspaceId, addonId, kept(id, delivery, error), generation);
    let result: Handled;
    try {
      result = await dispatch(request, target, delivery, generation, replayed ? undefined : id);
    } catch (error) {
      await failed(error instanceof Error ? error.name : "Error").catch((cause: unknown) =>
        reportAddonError(onError, cause, { source: "storage" }),
      );
      observe({ type: "webhook", workspaceId, event, outcome: "failed", status: 500 });
      throw error;
    }
    const status = result.response.status ?? 200;
    const done = accepted(result.response);
    // Clockify sends this one again, but nothing failed for it. A replayed one stays listed until a handler accepts it:
    // it does not come again.
    const failure = replayed === undefined ? status >= 500 && !result.sendAgain : !done;
    if (failure) await failed("HTTP " + status);
    else if (
      failedAt !== undefined &&
      (replayed !== undefined || (!result.waits && (done || result.sendAgain)))
    )
      await kit.settleFailure(workspaceId, addonId, id);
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
      const decode = env.decodeWebhookPayload ?? (await loadCodecs()).decodeWebhookPayload;
      const decoded = decode(event, request.body, { workspaceId });
      if (!decoded.ok) {
        // Clockify signed this body, and each repeat has the same one. Only the owner can help, with a newer SDK.
        const refusal = `A signed ${event} webhook was refused, and no handler ran: ${decoded.message}`;
        reportAddonError(onError, new Error(refusal), { source: "router", request });
        return { status: decoded.reason === "invalid-payload" ? 400 : 401 };
      }
      if (decoded.event !== event) return { status: 401 };
      const payload = { ...decoded.payload, event } as ClockifyWebhookEvent;
      return deliver(request, target, { at: now(), path, event, claims, payload });
    });
  }

  /** Run each kept failure of one installation again, through the same deduplication. */
  return async function replay(
    workspaceId: string,
    addonId: string,
    waitUntil?: WaitUntil,
  ): Promise<ReplayOutcome[]> {
    const outcomes: ReplayOutcome[] = [];
    for (const failure of await kit.failures(workspaceId, addonId)) {
      const target = byPath.get(failure.path)?.get(failure.event);
      const stored = failure.payload as unknown as Pick<Delivery, "claims" | "payload">;
      if (!target || !(await isActive(workspaceId, addonId))) {
        outcomes.push({ id: failure.id, event: failure.event, outcome: "skipped" });
        continue;
      }
      const { path, event, failedAt } = failure;
      // The payload is as old as the failure, so a newer delivery that waits replaces it.
      const delivery = { at: failedAt, path, event, ...stored };
      try {
        const answer = await deliver(
          storedRequest(delivery, waitUntil),
          target,
          delivery,
          failure.id,
        );
        const status = answer.status ?? 200;
        outcomes.push({
          id: failure.id,
          event: failure.event,
          outcome: accepted(answer) ? "done" : "failed",
          status,
        });
      } catch {
        outcomes.push({ id: failure.id, event: failure.event, outcome: "failed" });
      }
    }
    return outcomes;
  };
}
