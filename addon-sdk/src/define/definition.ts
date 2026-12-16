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
import { AddonDefinitionError, snapshot, type Collection } from "./common";
import {
  action,
  component,
  view,
  webhook,
  type Component,
  type HandlerContext,
  type HostedSettings,
  type Result,
  type Route,
  type Webhook,
} from "./handlers";
import type { job as preset } from "../jobs";
import { job, type JobDefinition } from "./jobs";
import type { Allowed, OperationList, PolicyInput, UnverifiedOperation, Uses } from "./policy";
import type { ManagedSettings, SettingsValues, Values } from "./settings";

export type Store = "memory" | SqlDialect;

export function checkTarget(runtime?: "node" | "worker", store?: Store) {
  if (
    (runtime !== undefined && runtime !== "node" && runtime !== "worker") ||
    (store !== undefined && !["memory", "sqlite", "postgres", "d1"].includes(store)) ||
    (runtime === "node" && store === "d1") ||
    (runtime === "worker" && (store === "sqlite" || store === "postgres"))
  )
    throw new AddonDefinitionError(`Incompatible ${runtime} runtime and store.`);
}

export interface DeletedContext {
  readonly workspaceId: string;
  readonly addonId: string;
  readonly claims: ClockifyLifecycleMatchedClaims;
  readonly payload: ClockifyDeletedLifecyclePayload;
  readonly db: SqlDatabase | undefined;
}

export type LifecycleContext<P, U extends Uses = never, S = Values> = HandlerContext<U, S> & {
  readonly payload: P;
};

type Hook<P, U extends Uses, S> =
  | ((ctx: LifecycleContext<P, U, S>) => Result)
  | (OperationList<U> & { handler(ctx: LifecycleContext<P, U, S>): Result });

type Built<T, F> = T | ((builder: F) => T);
type Settings<U extends Uses> = ManagedSettings | HostedSettings<U, Values>;
type Routes<U extends Uses, S> = Collection<Route<U, S>>;

interface Metadata extends PolicyInput {
  readonly key: string;
  readonly name: string;
  readonly schemaVersion?: ClockifySchemaVersion;
  readonly minimalSubscriptionPlan?: ClockifyMinimalSubscriptionPlan;
  readonly description?: string;
  readonly iconPath?: string;
  readonly baseUrl?: string;
  readonly store?: Store;
  readonly runtime?: "node" | "worker";
  readonly migrations?: readonly SqlMigration[];
  onDeleted?(ctx: DeletedContext): Result;
}

export interface AddonDefinition<
  U extends Uses = Uses,
  S = Values,
  I extends U = U,
  C extends U = U,
  M extends U = U,
> extends Metadata {
  readonly settings?: Settings<U>;
  readonly components?: Built<Collection<Component<U, S>>, typeof component>;
  readonly webhooks?: Built<Collection<Webhook<WebhookEventName, U, S, never>>, typeof webhook>;
  readonly actions?: Built<Routes<U, S>, typeof action>;
  readonly views?: Built<Routes<U, S>, typeof view>;
  readonly jobs?: Built<
    Readonly<
      Record<string, JobDefinition<U, S> | ReturnType<typeof preset<unknown, readonly U[]>>>
    >,
    typeof job
  >;
  readonly onInstalled?: Hook<ClockifyInstalledLifecyclePayload, I, S>;
  readonly onStatusChanged?: Hook<ClockifyStatusChangedLifecyclePayload, C, S>;
  readonly onSettingsUpdated?: Hook<ClockifySettingsUpdatedLifecyclePayload, M, S>;
}

export type AuthorInput<
  T extends Settings<Uses> | undefined,
  A extends UnverifiedOperation,
  I extends Allowed<A>,
  C extends Allowed<A>,
  M extends Allowed<A>,
> = AddonDefinition<Allowed<NoInfer<A>>, SettingsValues<NoInfer<T>>, I, C, M> & {
  readonly settings?: T;
  readonly acceptUnverifiedOperations?: readonly A[];
};

export type Definition = {
  [K in keyof AddonDefinition]: K extends "jobs"
    ? Readonly<Record<string, JobDefinition<Uses, Values>>>
    : K extends "webhooks"
      ? Collection<Webhook<WebhookEventName, Uses, Values>>
      : K extends "components" | "actions" | "views"
        ? Exclude<AddonDefinition[K], (...args: never[]) => unknown>
        : AddonDefinition[K];
};

export function resolveDefinition(input: AddonDefinition): Definition {
  const { components, webhooks, actions, views, jobs } = input;
  return snapshot({
    ...input,
    components: typeof components === "function" ? components(component) : components,
    webhooks: typeof webhooks === "function" ? webhooks(webhook) : webhooks,
    actions: typeof actions === "function" ? actions(action) : actions,
    views: typeof views === "function" ? views(view) : views,
    jobs: typeof jobs === "function" ? jobs(job) : jobs,
  }) as Definition;
}
