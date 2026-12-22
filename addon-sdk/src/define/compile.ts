import type { AddonScopeOperation } from "@apet97/clockify115-sdk/addon-scopes";
import type { WebhookEventName } from "@apet97/clockify115-sdk/webhook-events";
import {
  ClockifyManifestValidationError,
  validateClockifyMarketplaceRules,
} from "../clockify/clockify-manifest-validation";
import type {
  ClockifyComponent,
  ClockifyLifecycleEvent,
  ClockifySettings,
  ClockifyWebhook,
} from "../clockify/generated/v1_6";
import { isCanonicalRequestPath, pathParameterNames, pathShape } from "../shared/path";
import { parseVerifiedHttpUrl } from "../shared/loopback";
import {
  AddonDefinitionError,
  assertManifestJson,
  entries,
  slug,
  snapshot,
  type Collection,
} from "./common";
import { checkTarget, type ComponentAsset, type Definition } from "./definition";
import { checkDimensions, type Route, type Webhook } from "./handlers";
import { checkDeclaration } from "./inputs";
import { jobMachines, type Machine } from "./job-machines";
import { linkRoutes } from "./links";
import { compilePolicies, type OperationList, type Policy, type Uses } from "./policy";
import { checkOutside } from "./outside";
import { checkRestart } from "./schedules";
import { settingsManifest, type Values } from "./settings";

export interface CompileOptions {
  readonly publicOrigin?: string;
  readonly baseUrl?: string;
  readonly operations?: readonly AddonScopeOperation[];
}

type Page = Route<Uses, Values>;

export interface BrowserRoute {
  readonly method: "GET" | "POST";
  readonly path: string;
  readonly spec: Page;
  readonly admin: boolean;
  readonly subroute: boolean;
}

export interface Subscription extends ClockifyWebhook {
  readonly spec: Webhook<WebhookEventName, Uses, Values>;
}

const lifecycle: ClockifyLifecycleEvent[] = (
  ["INSTALLED", "DELETED", "STATUS_CHANGED", "SETTINGS_UPDATED"] as const
).map((type) => ({ type, path: "/lifecycle/" + slug(type) }));

export const assetTypes: Readonly<Record<ComponentAsset["type"], string>> = {
  module: "text/javascript; charset=utf-8",
  style: "text/css; charset=utf-8",
  svg: "image/svg+xml",
};

function validAsset(asset?: { type?: unknown; body?: unknown }) {
  return (
    typeof asset?.type === "string" &&
    Object.hasOwn(assetTypes, asset.type) &&
    typeof asset.body === "string"
  );
}

function validHook(hook?: { handler?: unknown }) {
  return typeof hook?.handler === "function";
}

function checkInstalled(hook: unknown, machines: readonly Machine[]) {
  if (hook === undefined || typeof hook === "function") return;
  const { uses, start, handler } = (hook ?? {}) as Readonly<Record<string, unknown>>;
  if (uses !== undefined)
    throw new AddonDefinitionError(
      'onInstalled cannot have uses: Clockify refuses the new installation token until the add-on has answered INSTALLED. Do the work in a job and start it with onInstalled: { start: "<job>" }.',
    );
  if (start === undefined) {
    if (!validHook({ handler })) throw new AddonDefinitionError("Missing lifecycle handler.");
    return;
  }
  if (handler !== undefined)
    throw new AddonDefinitionError(
      "onInstalled has both start and a handler. Keep start and do the handler's work first in the job, or keep the handler and call ctx.jobs.start in it.",
    );
  const machine = machines.find(({ name }) => name === start);
  if (!machine)
    throw new AddonDefinitionError(`onInstalled starts an unknown job ${String(start)}.`);
  if (typeof machine.spec.run !== "function")
    throw new AddonDefinitionError(`Job ${machine.name}: onInstalled needs its run method.`);
  checkRestart(machine, "run at each installation");
}

function checkWebhookOptions(
  at: string,
  {
    mode,
    key,
    coalesceKey,
  }: {
    readonly mode?: unknown;
    readonly key?: unknown;
    readonly coalesceKey?: unknown;
  },
) {
  if (mode !== undefined && mode !== "once" && mode !== "reconcile")
    throw new AddonDefinitionError(`${at} has mode ${String(mode)}. Use once or reconcile.`);
  if (coalesceKey !== undefined && (mode === "once" || key !== undefined))
    throw new AddonDefinitionError(
      `${at} has coalesceKey and ${key === undefined ? "mode once" : "a key"}. Remove one of them.`,
    );
  if ((mode === "once" || key !== undefined) && typeof key !== "function")
    throw new AddonDefinitionError(`${at} needs a key function for mode once.`);
  if (coalesceKey !== undefined && typeof coalesceKey !== "function")
    throw new AddonDefinitionError(`${at} needs coalesceKey to be a function.`);
}

function routes(def: Definition) {
  const registered = new Set([
    "GET /manifest",
    "GET /healthz",
    ...lifecycle.map((item) => "POST " + item.path),
  ]);
  const pages: BrowserRoute[] = [];
  const subscriptions: Subscription[] = [];
  const components: ClockifyComponent[] = [];

  function reserve(method: string, path: string, parameters = false) {
    if (!isCanonicalRequestPath(path) || path.endsWith("/") || path.includes("//"))
      throw new AddonDefinitionError(`Invalid route path ${path}.`);
    const names = pathParameterNames(path);
    if (names.length && !parameters)
      throw new AddonDefinitionError(
        `${path} has a path parameter. Clockify calls this route at its exact path; only views and actions take :name segments.`,
      );
    if (new Set(names).size !== names.length)
      throw new AddonDefinitionError(`${path} names a path parameter twice.`);
    const key = `${method} ${pathShape(path)}`;
    if (registered.has(key)) throw new AddonDefinitionError(`Duplicate route ${method} ${path}.`);
    registered.add(key);
  }

  function page(
    spec: Page,
    path: string,
    admin: boolean,
    subroute = false,
    method: "GET" | "POST" = "GET",
  ) {
    reserve(method, path, subroute);
    if (typeof spec.handler !== "function")
      throw new AddonDefinitionError(`Missing handler for ${path}.`);
    if (subroute && method === "GET" && spec.parseBody !== undefined)
      throw new AddonDefinitionError(`A GET view cannot declare parseBody for ${path}.`);
    if (spec.parseBody !== undefined && typeof spec.parseBody !== "function")
      throw new AddonDefinitionError(`Supply a parseBody function for ${path}.`);
    checkDeclaration(`${path} query`, spec.query);
    checkDeclaration(`${path} body`, spec.body);
    if (spec.body !== undefined && method !== "POST")
      throw new AddonDefinitionError(
        `${path} answers GET, so it has no body. Declare query instead.`,
      );
    if (spec.body !== undefined && spec.parseBody !== undefined)
      throw new AddonDefinitionError(`${path} declares both body and parseBody. Keep one of them.`);
    const access: unknown = spec.accessLevel;
    if (access !== undefined && access !== "ADMINS" && access !== "EVERYONE")
      throw new AddonDefinitionError(`Invalid access level for ${path}.`);
    pages.push({ spec, path, admin: admin || spec.accessLevel === "ADMINS", subroute, method });
  }

  function subroutes(
    source: { actions?: Collection<Page>; views?: Collection<Page> },
    admin = false,
  ) {
    for (const [id, spec] of entries(source.actions))
      page(spec, spec.path ?? "/actions/" + id, admin, true, "POST");
    for (const [id, spec] of entries(source.views))
      page(spec, spec.path ?? "/views/" + id, admin, true);
  }

  for (const [path, asset] of Object.entries(def.assets ?? {})) {
    reserve("GET", path);
    if (!validAsset(asset))
      throw new AddonDefinitionError(`Supply a module, style or SVG with a text body for ${path}.`);
  }

  for (const [id, spec] of entries(def.components)) {
    const {
      type,
      options,
      iconPath = def.iconPath,
      width,
      height,
      label = def.name,
      accessLevel = "EVERYONE",
    } = spec;
    checkDimensions(type, spec);
    const path = spec.path ?? "/components/" + (id || type);
    const admin = accessLevel === "ADMINS";
    page(spec, path, admin);
    subroutes(spec, admin);
    components.push({
      type,
      label,
      path,
      accessLevel,
      ...(options !== undefined && { options }),
      ...(iconPath !== undefined && { iconPath }),
      ...(width !== undefined && { width }),
      ...(height !== undefined && { height }),
    });
  }
  let settings: string | ClockifySettings | undefined;
  if (def.settings?.kind === "hosted") {
    settings = def.settings.path ?? "/settings";
    page(def.settings, settings, true);
    subroutes(def.settings, true);
  } else if (def.settings) {
    settings = settingsManifest(def.settings);
  }
  subroutes(def);
  const links = linkRoutes(def.links);
  for (const { path, spec } of links) {
    reserve("GET", path);
    if (spec.submit) reserve("POST", path);
  }
  const webhookPaths = new Map<string, Set<string>>();
  for (const [index, [id, spec]] of entries(def.webhooks).entries()) {
    const at = Array.isArray(def.webhooks) ? `webhooks[${index}]` : `webhooks.${id}`;
    const events = typeof spec.events === "string" ? [spec.events] : spec.events;
    if (
      !Array.isArray(events) ||
      !events.length ||
      events.some((event) => typeof event !== "string")
    )
      throw new AddonDefinitionError(`${at} needs events. Give one event name or a list of them.`);
    const repeated = events.find((event, index) => events.indexOf(event) !== index);
    if (repeated !== undefined)
      throw new AddonDefinitionError(`${at} lists ${repeated} twice. Remove one of them.`);
    if (typeof spec.handler !== "function")
      throw new AddonDefinitionError(`${at} has no handler. Add a handler function.`);
    checkWebhookOptions(at, spec);
    for (const event of events) {
      const path = spec.path ?? "/webhooks/" + slug(event);
      let names = webhookPaths.get(path);
      if (!names) {
        reserve("POST", path);
        names = new Set();
        webhookPaths.set(path, names);
      }
      if (names.has(event))
        throw new AddonDefinitionError(`Duplicate webhook ${event} at ${path}.`);
      names.add(event);
      subscriptions.push({ event, path, spec });
    }
  }
  return { pages, subscriptions, components, settings, links };
}

export function buildPlan(def: Definition, options: CompileOptions) {
  const {
    key,
    name,
    schemaVersion = "1.6",
    minimalSubscriptionPlan = "FREE",
    description,
    iconPath,
  } = def;
  checkTarget(def.runtime, def.store);
  const baseUrl = options.publicOrigin ?? options.baseUrl ?? def.baseUrl ?? "https://addon.invalid";
  if (parseVerifiedHttpUrl(baseUrl).origin !== baseUrl)
    throw new AddonDefinitionError("Use a bare public origin as the add-on base URL.");
  checkOutside(def.outside, def.variables);
  const { pages, subscriptions, components, settings, links } = routes(def);
  const machines = jobMachines(def.jobs);
  if (def.store === "memory" && machines.length)
    throw new AddonDefinitionError("Jobs require SQL storage");
  const handlers: OperationList[] = [
    ...pages.map((route) => route.spec),
    ...links.map((route) => route.spec),
    ...subscriptions.map((hook) => hook.spec),
    ...machines.map((machine) => machine.spec),
  ];
  checkInstalled(def.onInstalled, machines);
  for (const hook of [def.onStatusChanged, def.onSettingsUpdated]) {
    if (hook === undefined || typeof hook === "function") continue;
    if (!validHook(hook)) throw new AddonDefinitionError("Missing lifecycle handler.");
    handlers.push(hook);
  }
  if (def.onDeleted !== undefined && typeof def.onDeleted !== "function")
    throw new AddonDefinitionError("Expected an onDeleted callback.");
  function finalize(policy: Policy) {
    const manifest = {
      key,
      name,
      schemaVersion,
      minimalSubscriptionPlan,
      baseUrl,
      scopes: policy.scopes,
      lifecycle,
      components,
      webhooks: subscriptions.map(({ event, path }) => ({ event, path })),
      ...(settings !== undefined && { settings }),
      ...(description !== undefined && { description }),
      ...(iconPath !== undefined && { iconPath }),
    };
    assertManifestJson(manifest);
    const validated = validateClockifyMarketplaceRules(manifest);
    if (!validated.ok) {
      const cause = new ClockifyManifestValidationError(validated.issues);
      throw new AddonDefinitionError(cause.message, { cause });
    }
    return {
      manifest: snapshot(validated.value),
      policy,
      pages,
      links,
      subscriptions,
      machines,
      managed: def.settings?.kind === "managed" ? def.settings : undefined,
    };
  }
  const policy = compilePolicies(def, handlers, options.operations);
  return policy instanceof Promise ? policy.then(finalize) : finalize(policy);
}

export type AddonPlan = Awaited<ReturnType<typeof buildPlan>>;
