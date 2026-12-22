import type { WebhookEventName } from "@apet97/clockify115-sdk/webhook-events";
import type { ClockifySchemaVersion } from "../clockify/clockify-manifest";
import type { ClockifyMinimalSubscriptionPlan } from "../clockify/generated/v1_6";
import type {
  ClockifyDeletedLifecyclePayload,
  ClockifyInstalledLifecyclePayload,
  ClockifyLifecycleMatchedClaims,
  ClockifySettingsUpdatedLifecyclePayload,
  ClockifyStatusChangedLifecyclePayload,
} from "../clockify/clockify-lifecycle";
import type { SqlDatabase, SqlDialect, SqlMigration } from "../stores/sql";
import type { InstallMigration } from "./kit";
import { AddonDefinitionError, snapshot, type Collection } from "./common";
import {
  action,
  job,
  linkPage,
  component,
  type ComponentType,
  type DeclaredRoute,
  type RouteList,
  view,
  webhook,
  type Component,
  type HandlerContext,
  type HandlerResponse,
  type HostedSettings,
  type Result,
  type Route,
  type View,
  type Webhook,
} from "./handlers";
import type { Preset } from "../jobs/preset";
import { type JobDefinition } from "./jobs";
import type { LostAnswer } from "./deliver";
import type { Link } from "./links";
import type { Allowed, OperationList, PolicyInput, UnverifiedOperation, Uses } from "./policy";
import { withProjections, type DeclaredProjection } from "./projections";
import type { OutsideDeclarations, Passed, VariableDeclarations } from "./outside";
import type { ManagedSettings, SettingsValues, Values } from "./settings";

export type Store = "memory" | SqlDialect;

const targets = {
  node: ["memory", "sqlite", "postgres"],
  worker: ["memory", "d1"],
} as const satisfies Record<string, readonly Store[]>;

export function checkTarget(runtime?: unknown, store?: Store) {
  if (runtime !== undefined && runtime !== "node" && runtime !== "worker")
    throw new AddonDefinitionError(`Set runtime to "node" or "worker", not ${String(runtime)}.`);
  if (store !== undefined && !["memory", "sqlite", "postgres", "d1"].includes(store))
    throw new AddonDefinitionError(
      `Set store to "memory", "sqlite", "postgres" or "d1", not ${String(store)}.`,
    );
  const stores: readonly Store[] | undefined = runtime && targets[runtime];
  if (stores && store && !stores.includes(store))
    throw new AddonDefinitionError(
      `The ${runtime} runtime cannot use the ${store} store. Use ${stores.join(", ")}.`,
    );
}

/** What onDeleted gets. The SDK deletes the stored installation first, so there is no Clockify client. */
export interface DeletedContext {
  /** The workspace ID from the verified Clockify token. */
  readonly workspaceId: string;
  /** The add-on ID from the verified Clockify token. */
  readonly addonId: string;
  /** The claims of the verified Clockify token. */
  readonly claims: ClockifyLifecycleMatchedClaims;
  /** The verified DELETED lifecycle payload. */
  readonly payload: ClockifyDeletedLifecyclePayload;
  /** The add-on's SQL database, or `undefined` with the memory store. */
  readonly db: SqlDatabase | undefined;
  /** The declared outside services, by ID. `WithOutside` types them. */
  readonly outside: unknown;
  /** The operator's values of the add-on's own `variables`. */
  readonly variables: Readonly<Record<string, string>>;
}

export type LifecycleContext<P, U extends Uses = never, S = Values> = HandlerContext<U, S> & {
  /** The verified lifecycle payload. */
  readonly payload: P;
};

/**
 * What onInstalled gets. Clockify refuses the new installation token until the add-on has answered INSTALLED, so there
 * is no Clockify client. `onInstalled: { start: "<job>" }` starts a job, which has one.
 */
export type InstalledContext<S = Values> = Omit<
  LifecycleContext<ClockifyInstalledLifecyclePayload, never, S>,
  "clockify"
>;

type InstalledHook<S> =
  | ((ctx: Passed<InstalledContext<S>>) => Result<HandlerResponse>)
  | {
      handler(ctx: InstalledContext<S>): Result<HandlerResponse>;
      readonly start?: never;
      readonly uses?: never;
    }
  | { readonly start: string; readonly handler?: never; readonly uses?: never };

type Hook<P, U extends Uses, S> =
  | ((ctx: Passed<LifecycleContext<P, U, S>>) => Result<HandlerResponse>)
  | (OperationList<U> & { handler(ctx: LifecycleContext<P, U, S>): Result<HandlerResponse> });

type Built<T, F> = T | ((builder: F) => T);
type Settings<U extends Uses> = ManagedSettings | HostedSettings<U, Values>;
type Routes<U extends Uses, S> = Collection<Route<U, S>>;
type Job<U extends Uses, S, Id extends string = string> =
  JobDefinition<U, S, Id> | Preset<unknown, readonly U[], Id>;

export interface ComponentAsset {
  readonly type: "module" | "style" | "svg";
  readonly body: string;
}

interface Metadata extends PolicyInput {
  /** Public static modules, styles and SVG images keyed by same-origin path. */
  readonly assets?: Readonly<Record<string, ComponentAsset>>;
  readonly key: string;
  readonly name: string;
  readonly schemaVersion?: ClockifySchemaVersion;
  readonly minimalSubscriptionPlan?: ClockifyMinimalSubscriptionPlan;
  readonly description?: string;
  /** Path of the add-on icon. A component without its own icon uses it. Serve an SVG icon from assets. */
  readonly iconPath?: string;
  readonly baseUrl?: string;
  readonly store?: Store;
  readonly runtime?: "node" | "worker";
  readonly migrations?: readonly SqlMigration[];
  /** Data migrations that each installation runs once, in version order: at install, and at startup for existing installations. */
  readonly installMigrations?: readonly InstallMigration[];
  /** Local copies of Clockify records that the SDK keeps correct. Make each with `defineProjection`. They need an SQL store. */
  readonly projections?: readonly DeclaredProjection[];
  /** The services outside Clockify that the add-on talks to, by ID. A handler calls them on `ctx.outside`, and a job sends them messages with `ctx.deliver`. */
  readonly outside?: OutsideDeclarations;
  /** How `ctx.deliver` treats a message to one of these services. */
  readonly delivery?: { readonly lostAnswer: LostAnswer };
  /** The variables that the operator sets for the add-on itself, by name. A handler reads them on `ctx.variables`. */
  readonly variables?: VariableDeclarations;
  /** Runs after the SDK deleted the installation and every row that names it. Clean up outside systems here. */
  onDeleted?(ctx: DeletedContext): Result<HandlerResponse>;
}

export interface AddonDefinition<
  U extends Uses = Uses,
  S = Values,
  C extends U = U,
  M extends U = U,
> extends Metadata {
  readonly settings?: Settings<U>;
  readonly components?: Built<Collection<Component<U, S>>, typeof component>;
  readonly webhooks?: Built<Collection<Webhook<WebhookEventName, U, S, never>>, typeof webhook>;
  readonly actions?: Built<Routes<U, S>, typeof action>;
  readonly views?: Built<Collection<View<U, S>>, typeof view>;
  readonly jobs?: Built<Readonly<Record<string, Job<U, S>>>, typeof job>;
  /** Public pages opened through signed links. Each link acts on one subject of one installation. */
  readonly links?: Built<Readonly<Record<string, Link<U, S>>>, typeof linkPage>;
  /**
   * Runs after the SDK stored the installation. A handler has no Clockify client. With `{ start: "<job>" }` the SDK starts
   * that job with its name as the subject ID, so it never runs twice at the same time for one installation. A run that
   * fails starts again: first after about 5 minutes, then after pauses that double, at most once a day.
   */
  readonly onInstalled?: InstalledHook<S>;
  readonly onStatusChanged?: Hook<ClockifyStatusChangedLifecyclePayload, C, S>;
  readonly onSettingsUpdated?: Hook<ClockifySettingsUpdatedLifecyclePayload, M, S>;
}

type Builders = {
  components: typeof component;
  actions: typeof action;
  views: typeof view;
  jobs: typeof job;
  webhooks: typeof webhook;
  links: typeof linkPage;
};

type Group = keyof Builders;
type SlotOf<T> = T extends { readonly oneOpenPerWorkspace?: infer Limit }
  ? Extract<Limit, { readonly job: string }>["job"]
  : never;
type MatchingSlot<H, Name, Slot = SlotOf<H> | SlotOf<H["states" & keyof H]>> = string extends Slot
  ? unknown
  : [Slot] extends [Name]
    ? unknown
    : never;

type Declaration<
  K extends Group,
  U extends Uses,
  S,
  E extends WebhookEventName,
  Name extends string,
  H,
  Id extends string = Extract<H["id" & keyof H], string>,
> = K extends "components"
  ? Component<U, S, ComponentType, unknown>
  : K extends "webhooks"
    ? Webhook<E, U, S>
    : K extends "jobs"
      ? string extends Id
        ? Job<U, S> & MatchingSlot<H, Name>
        : Job<U, S, Name>
      : K extends "links"
        ? Link<U, S>
        : DeclaredRoute<H, U, S, K>;

type InferredFields = "id" | "states" | "oneOpenPerWorkspace" | "parseBody";
type Selection<H, U extends Uses, S> = {
  readonly [
    P in keyof H & ("uses" | "events" | "actions" | "views" | InferredFields)
  ]?: P extends "events"
    ? H[P] | readonly H[P][]
    : P extends "uses"
      ? readonly H[P][]
      : P extends InferredFields
        ? H[P]
        : RouteList<H[P], U, S, P>;
};

type Reserved<K extends Group> = (K extends "webhooks" ? unknown : { readonly events?: never }) &
  (K extends "components" ? unknown : { readonly actions?: never; readonly views?: never });

type Declarations<K extends Group, H, U extends Uses, S> = {
  readonly [P in keyof H]: Selection<H[P], U, S> &
    Reserved<K> &
    Declaration<
      K,
      Extract<H[P]["uses" & keyof H[P]], U>,
      S,
      Extract<H[P]["events" & keyof H[P]], WebhookEventName>,
      Extract<P, string>,
      H[P]
    >;
};

type Authored<G, U extends Uses, S> = {
  readonly [K in keyof G & Group]?: Built<
    Declarations<K, G[K], U, S> &
      (K extends "jobs" | "links" ? Readonly<Record<string, unknown>> : unknown),
    Builders[K]
  >;
};

type NoSettings = SettingsValues<undefined>;
type HostedInput<H, U extends Uses> = Selection<H, U, NoSettings> &
  HostedSettings<Extract<H["uses" & keyof H], U>, NoSettings, unknown> & {
    readonly events?: never;
  };

export type AuthorInput<
  T extends ManagedSettings | undefined,
  A extends UnverifiedOperation,
  C extends Allowed<A>,
  M extends Allowed<A>,
  G extends object,
  H extends object,
> = Omit<
  AddonDefinition<Allowed<NoInfer<A>>, SettingsValues<NoInfer<T>>, C, M>,
  Group | "settings"
> &
  Authored<G, Allowed<NoInfer<A>>, SettingsValues<NoInfer<T>>> & {
    readonly settings?: T | HostedInput<H, Allowed<NoInfer<A>>>;
    readonly acceptUnverifiedOperations?: readonly A[];
  };

export type Definition = {
  [K in keyof AddonDefinition]: K extends "jobs"
    ? Readonly<Record<string, JobDefinition<Uses, Values>>>
    : K extends "links"
      ? Readonly<Record<string, Link<Uses, Values>>>
      : K extends "webhooks"
        ? Collection<Webhook<WebhookEventName, Uses, Values>>
        : K extends "components" | "actions" | "views"
          ? Exclude<AddonDefinition[K], (...args: never[]) => unknown>
          : AddonDefinition[K];
};

export function resolveDefinition(input: AddonDefinition): Definition {
  const { components, webhooks, actions, views, jobs, links } = input;
  return snapshot({
    ...input,
    components: typeof components === "function" ? components(component) : components,
    actions: typeof actions === "function" ? actions(action) : actions,
    views: typeof views === "function" ? views(view) : views,
    links: typeof links === "function" ? links(linkPage) : links,
    ...withProjections(input.projections, {
      webhooks: typeof webhooks === "function" ? webhooks(webhook) : webhooks,
      jobs: typeof jobs === "function" ? jobs(job) : jobs,
    } as Parameters<typeof withProjections>[1]),
  }) as Definition;
}
