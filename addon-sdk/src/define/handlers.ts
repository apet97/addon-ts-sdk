import type { WebhookEventName, WebhookEventOf } from "@apet97/clockify115-sdk/webhook-events";
import type { ClockifyComponent } from "../clockify/generated/v1_6";
import type { ClockifyLifecycleMatchedClaims } from "../clockify/clockify-lifecycle";
import type { BridgeWorkspace } from "../clockify115";
import type { AddonRequest } from "../shared/request";
import type { AddonResponse } from "../shared/response";
import type { SqlDatabase } from "../stores/sql";
import { AddonDefinitionError, type Collection } from "./common";
import type { AddonJobs } from "./jobs";
import type { OperationList, Uses } from "./policy";
import type { Values } from "./settings";

export type HandlerResult =
  AddonResponse | Response | object | string | number | boolean | null | void;
export type Result = HandlerResult | Promise<HandlerResult>;

export interface HandlerContext<U extends Uses = never, S = Values> {
  readonly workspaceId: string;
  readonly addonId: string;
  readonly publicOrigin: string;
  readonly parentOrigin: string;
  readonly claims: ClockifyLifecycleMatchedClaims;
  readonly request: AddonRequest;
  readonly clockify: BridgeWorkspace<U>;
  readonly settings: S;
  readonly jobs: AddonJobs;
  readonly db: SqlDatabase | undefined;
}

export type ComponentContext<U extends Uses = never, S = Values> = HandlerContext<U, S> & {
  readonly userId: string;
  readonly body: unknown;
};

export type Route<U extends Uses, S> = OperationList<U> & {
  readonly id?: string;
  readonly path?: string;
  readonly accessLevel?: ClockifyComponent["accessLevel"];
  handler(ctx: ComponentContext<U, S>): Result;
};

interface Subroutes<U extends Uses, S> {
  readonly actions?: Collection<Route<U, S>>;
  readonly views?: Collection<Route<U, S>>;
}

export interface HostedSettings<U extends Uses, S, N extends Uses = U>
  extends Route<U, S>, Subroutes<N, S> {
  readonly kind: "hosted";
}

type ComponentType = ClockifyComponent["type"];
type Dimensions<T extends ComponentType> = T extends "widget"
  ? { readonly width?: number; readonly height?: number }
  : { readonly width?: never; readonly height?: never };

type ComponentOptions<T extends ComponentType, U extends Uses, S, N extends Uses> = Route<U, S> &
  Subroutes<N, S> &
  Dimensions<T> & {
    readonly label?: string;
    readonly iconPath?: string;
    readonly options?: Record<string, unknown>;
  };

export type Component<
  U extends Uses,
  S,
  T extends ComponentType = ComponentType,
  N extends Uses = U,
> = T extends ComponentType ? ComponentOptions<T, U, S, N> & { readonly type: T } : never;

export function checkDimensions(type: ComponentType, spec: { width?: number; height?: number }) {
  for (const field of ["width", "height"] as const) {
    if (!(field in spec)) continue;
    if (type !== "widget") throw new AddonDefinitionError(`Only a widget can specify ${field}.`);
    if (!Number.isInteger(spec[field]))
      throw new AddonDefinitionError(`Widget ${field} must be an integer.`);
  }
}

function constructor<T extends ComponentType>(type: T) {
  return <const U extends Uses = never, S = Values, const N extends Uses = never>(
    spec: ComponentOptions<T, U, S, N>,
  ): Component<NoInfer<U>, S, T, NoInfer<N>> => {
    checkDimensions(type, spec);
    return { ...spec, type } as Component<U, S, T, N>;
  };
}

export const component = {
  sidebar: constructor("sidebar"),
  widget: constructor("widget"),
  timeoffTab: constructor("timeoff.tab"),
  scheduleTab: constructor("schedule.tab"),
  approvalsTab: constructor("approvals.tab"),
  reportsTab: constructor("reports.tab"),
  activityTab: constructor("activity.tab"),
  teamTab: constructor("team.tab"),
  projectsTab: constructor("projects.tab"),
  invoicesAction: constructor("invoices.action"),
  timeentriesAction: constructor("timeentries.action.uiblocks"),
};

/** A signed, admin-only settings page. */
export function hostedSettings<
  const U extends Uses = never,
  S = Values,
  const N extends Uses = never,
>(spec: Omit<HostedSettings<U, S, N>, "kind">): HostedSettings<NoInfer<U>, S, NoInfer<N>> {
  return {
    ...spec,
    kind: "hosted",
    path: spec.path ?? "/settings",
    accessLevel: "ADMINS",
  } as HostedSettings<NoInfer<U>, S, NoInfer<N>>;
}

/** A same-origin POST handler authenticated with the component credential. */
export function action<const U extends Uses = never, S = Values>(
  spec: Route<U, S>,
): Route<NoInfer<U>, S> {
  return spec as Route<NoInfer<U>, S>;
}

/** A same-origin GET handler authenticated with the component credential. */
export function view<const U extends Uses = never, S = Values>(
  spec: Route<U, S>,
): Route<NoInfer<U>, S> {
  return spec as Route<NoInfer<U>, S>;
}

export type WebhookContext<
  E extends WebhookEventName,
  U extends Uses = never,
  S = Values,
> = HandlerContext<U, S> & { readonly payload: WebhookEventOf<E>; readonly event: E };

type Key<E extends WebhookEventName> = {
  key(payload: WebhookEventOf<E>, claims: ClockifyLifecycleMatchedClaims): string;
}["key"];

export type Webhook<
  E extends WebhookEventName,
  U extends Uses,
  S,
  D extends WebhookEventName = E,
> = OperationList<U> & {
  readonly id?: string;
  readonly events: E | readonly E[];
  readonly path?: string;
  readonly coalesceKey?: Key<E>;
  handler(ctx: WebhookContext<D, U, S>): Result;
} & (
    | { readonly mode: "once"; readonly key: Key<E> }
    | { readonly mode?: "reconcile"; readonly key?: Key<E> }
  );

/** Reconcile entity notifications by default. Once-only work needs a stable business key. */
export function webhook<const E extends WebhookEventName, const U extends Uses = never, S = Values>(
  spec: Webhook<E, U, S>,
): Webhook<NoInfer<E>, NoInfer<U>, S> {
  return spec as Webhook<NoInfer<E>, NoInfer<U>, S>;
}
