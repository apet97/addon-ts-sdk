import type { WebhookEventName, WebhookEventOf } from "@apet97/clockify115-sdk/webhook-events";
import type { ClockifyComponent } from "../clockify/generated/v1_6";
import type { ClockifyLifecycleMatchedClaims } from "../clockify/clockify-lifecycle";
import type { BridgeWorkspace } from "../clockify115";
import type { AddonRequest } from "../shared/request";
import type { Result } from "./responses";
import type { SqlDatabase } from "../stores/sql";
import { AddonDefinitionError, type Collection, type JsonValue } from "./common";
import type { AddonJobs, JobOptions } from "./jobs";
import type { OperationList, Uses } from "./policy";
import type { ManagedSettings, SettingsValues, Values } from "./settings";

export type { HandlerResult, Result } from "./responses";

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

export type ComponentContext<U extends Uses = never, S = Values, Body = unknown> = HandlerContext<
  U,
  S
> & {
  readonly userId: string;
  readonly body: Body;
};

type RouteHandler<U extends Uses, S, Body, Reply extends Result> = OperationList<U> & {
  readonly id?: string;
  readonly path?: string;
  readonly accessLevel?: ClockifyComponent["accessLevel"];
  handler(ctx: ComponentContext<U, S, Body>): Reply;
};

export type Route<
  U extends Uses,
  S,
  Body = unknown,
  Reply extends Result = Result,
  Wire = unknown,
> = RouteHandler<U, S, Body, Reply> & {
  /** Validate input before dispatch. Throw to reject a malformed request with HTTP 400. */
  readonly parseBody?: { parse(input: Wire): Body }["parse"];
};

interface Subroutes<U extends Uses, S> {
  readonly actions?: Collection<Route<U, S>>;
  readonly views?: Collection<Route<U, S>>;
}

export type RouteList<C, U extends Uses, S> = {
  readonly [K in keyof C]: Route<Extract<C[K], U>, S> & { readonly uses?: readonly C[K][] };
};

type Nested<C, U extends Uses, S> = {
  readonly [K in keyof C & ("actions" | "views")]?: RouteList<C[K], U, S>;
};

export type HostedSettings<U extends Uses, S, N = Subroutes<U, S>> = Route<U, S> &
  N & { readonly kind: "hosted" };

export type ComponentType = ClockifyComponent["type"];
type Dimensions<T extends ComponentType> = T extends "widget"
  ? { readonly width?: number; readonly height?: number }
  : { readonly width?: never; readonly height?: never };

type ComponentOptions<T extends ComponentType, U extends Uses, S, N> = Route<U, S> &
  N &
  Dimensions<T> & {
    readonly label?: string;
    readonly iconPath?: string;
    readonly options?: Readonly<Record<string, JsonValue>>;
  };

type ComponentDescriptor<T extends ComponentType, U extends Uses, S, N> = ComponentOptions<
  T,
  U,
  S,
  N
> & { readonly type: T };

export type Component<
  U extends Uses,
  S,
  T extends ComponentType = ComponentType,
  N = Subroutes<U, S>,
> = T extends ComponentType ? ComponentDescriptor<T, U, S, N> : never;

export function checkDimensions(type: ComponentType, spec: { width?: number; height?: number }) {
  for (const field of ["width", "height"] as const) {
    if (!(field in spec)) continue;
    if (type !== "widget") throw new AddonDefinitionError(`Only a widget can specify ${field}.`);
    if (!Number.isInteger(spec[field]))
      throw new AddonDefinitionError(`Widget ${field} must be an integer.`);
  }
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
  handler(ctx: WebhookContext<D, U, S>): Result;
} & (
    | { readonly mode: "once"; readonly key: Key<E>; readonly coalesceKey?: never }
    | { readonly mode?: "reconcile"; readonly key?: Key<E>; readonly coalesceKey?: never }
    | { readonly mode?: "reconcile"; readonly key?: never; readonly coalesceKey: Key<E> }
  );

/** A signed, admin-only settings page. */
export function hostedSettings<
  const U extends Uses = never,
  S = Record<never, never>,
  const N extends object = object,
>(spec: Route<U, S> & Nested<N, Uses, S>): HostedSettings<NoInfer<U>, S, ComponentChildren<N, S>> {
  return {
    ...spec,
    kind: "hosted",
    path: spec.path ?? "/settings",
    accessLevel: "ADMINS",
  } as HostedSettings<NoInfer<U>, S, ComponentChildren<N, S>>;
}

type ComponentChildren<N, S> = keyof N extends never ? unknown : Nested<N, Uses, S>;

/** Bind separately declared handlers to the same managed settings as the add-on. */
export function handlersFor<const M extends ManagedSettings | undefined = undefined>(
  _settings?: M,
) {
  type Defaults = SettingsValues<M>;
  function constructor<T extends ComponentType>(type: T) {
    return <const U extends Uses = never, S = Defaults, const N extends object = object>(
      spec: ComponentOptions<T, U, S, Nested<N, Uses, S>>,
    ): ComponentDescriptor<T, NoInfer<U>, S, ComponentChildren<N, S>> => {
      checkDimensions(type, spec);
      return { ...spec, type } as ComponentDescriptor<T, NoInfer<U>, S, ComponentChildren<N, S>>;
    };
  }

  const component = {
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

  function action<
    const U extends Uses = never,
    S = Defaults,
    Body = unknown,
    Reply extends Result = Result,
    Wire = unknown,
  >(
    spec: RouteHandler<U, S, Body, Reply> & { readonly parseBody?: (input: Wire) => Body },
  ): Route<NoInfer<U>, S, Body, Reply, Wire> {
    return spec as Route<NoInfer<U>, S, Body, Reply, Wire>;
  }

  const view = action;

  function webhook<const E extends WebhookEventName, const U extends Uses = never, S = Defaults>(
    spec: Webhook<E, U, S>,
  ): Webhook<NoInfer<E>, NoInfer<U>, S> {
    return spec as Webhook<NoInfer<E>, NoInfer<U>, S>;
  }
  function job<
    const U extends Uses = never,
    S = Defaults,
    const Id extends string = never,
    const Slot extends ([Id] extends [never] ? string : NoInfer<Id>) = Id,
  >(spec: JobOptions<U, S, Id, Slot>): JobOptions<NoInfer<U>, S, Id, Slot> {
    return spec as JobOptions<NoInfer<U>, S, Id, Slot>;
  }

  return { component, action, view, webhook, job };
}

const defaults = handlersFor();
export const component = defaults.component;
/** A same-origin POST handler authenticated with the component credential. */
export const action = defaults.action;
/** A same-origin GET handler authenticated with the component credential. */
export const view = defaults.view;
/** Reconcile entity notifications by default. Once-only work needs a stable business key. */
export const webhook = defaults.webhook;
/** A job with a workspace client restricted to its own operations. */
export const job = defaults.job;
