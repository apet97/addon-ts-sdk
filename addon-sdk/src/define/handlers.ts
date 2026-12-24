import type { WorkspaceData } from "./kit";
import type { AddonSecrets } from "./secrets";
import type { WebhookEventName, WebhookEventOf } from "@apet97/clockify115-sdk/webhook-events";
import type { ClockifyComponent } from "../clockify/generated/v1_6";
import type { ClockifyLifecycleMatchedClaims } from "../clockify/clockify-lifecycle";
import type { BridgeWorkspace } from "../clockify115";
import type { AddonRequest } from "../shared/request";
import type { HandlerResponse, Result } from "./responses";
import type { SqlDatabase } from "../stores/sql";
import { AddonDefinitionError, type Collection, type JsonValue } from "./common";
import type { AddonJobs, JobOptions } from "./jobs";
import type { AddonLinks, Link } from "./links";
import type { Passed } from "./outside";
import type { OperationList, Uses } from "./policy";
import type { ManagedSettings, SettingsValues, Values } from "./settings";
import type { InputDeclaration, InputValues, PathParams, TimeWindow } from "./inputs";

export type { HandlerResponse, HandlerResult, Result } from "./responses";

export interface HandlerContext<U extends Uses = never, S = Values> {
  /** The workspace ID from the verified Clockify token. */
  readonly workspaceId: string;
  /** The add-on ID from the verified Clockify token. */
  readonly addonId: string;
  /** The add-on's public base URL, which the manifest gives as `baseUrl`. */
  readonly publicOrigin: string;
  /** The exact Clockify origin that frames the add-on pages. */
  readonly parentOrigin: string;
  /** The claims of the verified Clockify token. */
  readonly claims: ClockifyLifecycleMatchedClaims;
  /** The request: method, path, headers, query and body. */
  readonly request: AddonRequest;
  /** The Clockify operations in `uses`, for this workspace. A component, a view and an action call with the viewer's token, and so with the viewer's rights. A webhook, a lifecycle hook, a job and a link page call with the installation token. `installed` and `deleted` have no client. Another operation throws `BridgeGuardError`. */
  readonly clockify: BridgeWorkspace<U>;
  /** The managed setting values. A field without a saved value has its declared value. */
  readonly settings: S;
  /** Start this installation's declared jobs and read their subjects. */
  readonly jobs: AddonJobs;
  /** Signed links to this installation's public link pages. */
  readonly links: AddonLinks;
  /** The add-on's SQL database, or `undefined` with the memory store. */
  readonly db: SqlDatabase | undefined;
  /** JSON storage confined to this installation. Uninstall deletes it. */
  readonly storage: WorkspaceData;
  /** The services in `outside` of the spec, by ID, such as `ctx.outside.mail.fetch("/search", init)`. A job sends them messages with `ctx.deliver`. There is no other way to call a host outside Clockify. The generated context types them with `WithOutside`; without a declaration there is nothing to call. */
  readonly outside: unknown;
  /** The operator's values of `variables` in the spec, by name, checked at startup. Never log a secret one. */
  readonly variables: Readonly<Record<string, string>>;
  /** The secrets of this installation that a person types or the add-on makes, encrypted at rest. Keep a signing secret, a bot token or a private address here, not in a table or in `storage`. Uninstall deletes them. A value that the operator sets for every installation is a variable, not one of these. */
  readonly secrets: AddonSecrets;
  /**
   * The time in milliseconds since the epoch, on the add-on's clock (the `now` given to `instantiate`): the real time
   * in production, Clockify's time under `checkInvariants` and the local host. Read the time here, not from
   * `Date.now()` or `new Date()`, so that tests run the handler at the dates they choose. A reading of Clockify is as
   * old as its request: to compare which state is newer, take the time before the read.
   */
  now(): number;
}

export type ComponentContext<U extends Uses = never, S = Values, Body = unknown> = HandlerContext<
  U,
  S
> & {
  /** The Clockify user who opened the page, from the verified token. */
  readonly userId: string;
  /** The request body, after `parseBody` or the `body` declaration when the route has one. A throw from `parseBody` answers HTTP 400. */
  readonly body: Body;
  /** The query parameters: the declared ones checked and converted (a bad one answers HTTP 400), otherwise the first value of each. */
  readonly query: Readonly<Record<string, QueryValue | undefined>>;
  /** The `:name` segments of the route path, such as `jobId` for `/api/sweeps/:jobId`. */
  readonly params: Readonly<Record<string, string>>;
  /**
   * The IANA time zone that the viewer's token names, or UTC when it names none, as for a workspace owner.
   * `viewerCalendar` gives the zone of every viewer.
   */
  readonly timeZone: string;
  /**
   * The instants that bound the calendar days `from` through `to` (inclusive, YYYY-MM-DD) in
   * `timeZone`, or in `ctx.timeZone` without it. Pass the zone of `viewerCalendar` for the viewer's days. A bad day or `to` before `from` throws HttpError 400.
   */
  days(from: string, to?: string, timeZone?: string): TimeWindow;
};

/** One query value after a declaration converts it. */
export type QueryValue = string | number | boolean | string[];

/** What a route's `path`, `query` and `body` declaration add to the handler context. */
export type RouteInputs<
  P extends string = string,
  Q = InputDeclaration,
  B = InputDeclaration,
> = (string extends P ? unknown : { readonly params: PathParams<P> }) &
  (InputDeclaration extends Q ? unknown : { readonly query: InputValues<Q> }) &
  (InputDeclaration extends B ? unknown : { readonly body: InputValues<B> });

type RouteOptions<
  U extends Uses,
  P extends string = string,
  Q = InputDeclaration,
  B = InputDeclaration,
> = OperationList<U> & {
  readonly id?: string;
  /** The URL path. A view or action path can have `:name` segments, which arrive in `ctx.params`. */
  readonly path?: P;
  readonly accessLevel?: ClockifyComponent["accessLevel"];
  /** Declared query parameters, checked before the handler runs; a bad request gets HTTP 400. */
  readonly query?: Q;
  /** Declared JSON body fields of an action, checked before the handler runs; a bad body gets HTTP 400. */
  readonly body?: B;
};
type RouteHandler<
  U extends Uses,
  S,
  Body,
  Reply extends Result,
  P extends string = string,
  Q = InputDeclaration,
  B = InputDeclaration,
> = RouteOptions<U, P, Q, B> & {
  readonly handler: (
    ctx: Passed<ComponentContext<NoInfer<U>, S, NoInfer<Body>>> &
      RouteInputs<NoInfer<P>, NoInfer<Q>, NoInfer<B>>,
  ) => Reply;
};

export type View<
  U extends Uses,
  S,
  Body = unknown,
  Reply extends Result = Result,
  P extends string = string,
  Q = InputDeclaration,
> = RouteHandler<U, S, Body, Reply, P, Q> & { readonly parseBody?: never; readonly body?: never };

type ActionBody<Body, Wire> = [Wire] extends [Body]
  ? { readonly parseBody?: (input: Wire) => Body }
  : { readonly parseBody: (input: Wire) => Body };

type Action<
  U extends Uses,
  S,
  Body,
  Reply extends Result,
  Wire,
  P extends string = string,
  Q = InputDeclaration,
  B = InputDeclaration,
> = RouteHandler<U, S, Body, Reply, P, Q, B> & ActionBody<Body, Wire>;

export type Route<U extends Uses, S> = RouteOptions<U> & {
  handler(ctx: ComponentContext<U, S>): Result;
  /** Validate input before dispatch. Throw to reject a malformed request with HTTP 400. */
  readonly parseBody?: { parse(input: unknown): unknown }["parse"];
};

type ParsedBody<H> = H extends { readonly parseBody?: (input: never) => infer B } ? B : unknown;
type Page<
  U extends Uses,
  S,
  Body = unknown,
  Reply extends Result = Result<HandlerResponse>,
> = RouteHandler<U, S, Body, Reply> & Pick<Route<U, S>, "parseBody">;
export type DeclaredRoute<H, U extends Uses, S, Group> = Group extends "views"
  ? View<U, S>
  : Page<U, S, ParsedBody<H>, Result>;

interface Subroutes<U extends Uses, S> {
  readonly actions?: Collection<Route<U, S>>;
  readonly views?: Collection<View<U, S>>;
}

export type RouteList<C, U extends Uses, S, Group> = {
  readonly [K in keyof C]: DeclaredRoute<C[K], Extract<C[K]["uses" & keyof C[K]], U>, S, Group> & {
    readonly [P in keyof C[K] & ("uses" | "parseBody")]?: P extends "uses"
      ? readonly C[K][P][]
      : C[K][P];
  };
};

type Nested<C, U extends Uses, S> = {
  readonly [K in keyof C & ("actions" | "views")]?: RouteList<C[K], U, S, K>;
};

export type HostedSettings<U extends Uses, S, N = Subroutes<U, S>> = Page<U, S> &
  N & { readonly kind: "hosted" };

export type ComponentType = ClockifyComponent["type"];
type Dimensions<T extends ComponentType> = T extends "widget"
  ? { readonly width?: number; readonly height?: number }
  : { readonly width?: never; readonly height?: never };

type ComponentOptions<T extends ComponentType, U extends Uses, S, N> = Page<U, S> &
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

type Delivery<E extends WebhookEventName> = {
  /** The delivery body, decoded for this event. A body that does not decode gets HTTP 400 before the handler runs. */
  readonly payload: WebhookEventOf<E>;
  /** The event from the verified `clockify-webhook-event-type` header. */
  readonly event: E;
  /**
   * When the delivery arrived, on the clock of `now()`. Clockify documents that it sends a refused delivery again
   * up to four times, the last one 72 hours later. When this handler failed for it before, this is the time of the first
   * attempt that failed.
   */
  readonly receivedAt: number;
};

export type WebhookContext<
  E extends WebhookEventName,
  U extends Uses = never,
  S = Values,
> = HandlerContext<U, S> &
  ([E] extends [never] ? Delivery<E> : E extends WebhookEventName ? Delivery<E> : never);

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
  handler(ctx: WebhookContext<D, U, S>): Result<HandlerResponse>;
  // Deliveries about one record run one after another. With `reconcile`, `key` names another record than the event does.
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
>(spec: Page<U, S> & Nested<N, Uses, S>): HostedSettings<NoInfer<U>, S, ComponentChildren<N, S>> {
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
      spec: ComponentOptions<T, U, NoInfer<S>, Nested<N, Uses, NoInfer<S>>>,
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
    Wire = Body,
    const P extends string = string,
    const Q extends InputDeclaration = InputDeclaration,
    const B extends InputDeclaration = InputDeclaration,
  >(
    spec: Action<U, NoInfer<S>, Body, Reply, Wire, P, Q, B>,
  ): Action<NoInfer<U>, S, Body, Reply, Wire> {
    // The runtime checks the path, query and body that typed the handler, so the route joins any collection.
    return spec as unknown as Action<NoInfer<U>, S, Body, Reply, Wire>;
  }

  function view<
    const U extends Uses = never,
    S = Defaults,
    Body = unknown,
    Reply extends Result = Result,
    const P extends string = string,
    const Q extends InputDeclaration = InputDeclaration,
  >(spec: View<U, NoInfer<S>, Body, Reply, P, Q>): View<NoInfer<U>, S, Body, Reply> {
    return spec as unknown as View<NoInfer<U>, S, Body, Reply>;
  }

  function webhook<const E extends WebhookEventName, const U extends Uses = never, S = Defaults>(
    spec: Webhook<E, U, S>,
  ): Webhook<NoInfer<E>, NoInfer<U>, S> {
    return spec as Webhook<NoInfer<E>, NoInfer<U>, S>;
  }
  function job<
    const U extends Uses = never,
    S = Defaults,
    const Id extends string = string,
    const Slot extends NoInfer<Id> = Id,
  >(spec: JobOptions<U, S, Id, Slot>): JobOptions<NoInfer<U>, S, Id, Slot> {
    return spec as JobOptions<NoInfer<U>, S, Id, Slot>;
  }
  function linkPage<const U extends Uses = never, S = Defaults, Body = unknown>(
    spec: Link<U, NoInfer<S>, Body>,
  ): Link<NoInfer<U>, S, Body> {
    return spec as Link<NoInfer<U>, S, Body>;
  }

  return { component, action, view, webhook, job, linkPage };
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
/** A public page opened through a signed link that names one subject. */
export const linkPage = defaults.linkPage;
