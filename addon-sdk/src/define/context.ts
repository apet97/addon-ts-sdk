import { brandClass } from "../shared/brand";
import type { decodeWebhookPayload } from "@apet97/clockify115-sdk/webhook-codecs";
import type { WebhookEventName } from "@apet97/clockify115-sdk/webhook-events";
import type { BodyLimitOptions } from "../adapters/body-limit";
import type { ClockifyPublicKeyInput } from "../clockify/clockify-crypto-key";
import type { ClockifyLifecycleMatchedClaims } from "../clockify/clockify-lifecycle";
import { createClockifySignatureParser } from "../clockify/clockify-public-key";
import type {
  ClockifyAddonClaims,
  ClockifySignatureParser,
} from "../clockify/clockify-signature-parser";
import { logAddonError, redactClockifyError } from "../clockify/clockify-observability";
import {
  BridgeGuardError,
  createClockifyBridgeClient,
  serviceOrigins,
  type BridgeWorkspace,
  type ServiceOriginOptions,
  type TokenSource,
} from "../clockify115";
import { reportAddonError, type AddonErrorReporter } from "../shared/addon";
import { AddonStorageError } from "../shared/errors";
import { takesOwnErrors } from "../shared/own-errors";
import type { AddonRequest } from "../shared/request";
import { sleepOrAbort } from "../shared/retry";
import { AddonDefinitionError } from "./common";
import type { AddonPlan, CompileOptions } from "./compile";
import type { Definition } from "./definition";
import type { HandlerContext } from "./handlers";
import type { JobOptionsOverride, JobService } from "./jobs";
import { KIT_COLLECTIONS } from "./kit-collections";
import { linkCredentials, type AddonLinks, type LinkContext, type LinkRoute } from "./links";
import type { OperationList, Uses } from "./policy";
import { awaitActivation, type Connection } from "./activation";
import { settingValues, unfitText, type Values } from "./settings";
import type { AddonStores, StorageOptions } from "./storage";
import { addonSecrets } from "./secrets";
import type { RequestBudget, RequestBudgetOptions, RequestOwner } from "./budget";
import type { Kit, WorkspaceData } from "./kit";
import type { SentWrites } from "./failures";
import { bare, type AddonEvent, type AddonObserver } from "./observe";
import { reportingParser } from "./refused-tokens";
import { requestTime, timedClient, type arrival, type RequestTime } from "./request-time";
import { operatorValues, type OutsideEnv } from "./outside";

export interface RuntimeEnv
  extends StorageOptions, CompileOptions, BodyLimitOptions, ServiceOriginOptions, OutsideEnv {
  /** Exact Clockify iframe parent. Required to verify the signed service origins. */
  readonly parentOrigin?: string;
  readonly parser?: ClockifySignatureParser;
  readonly publicKey?: ClockifyPublicKeyInput;
  readonly expectedWorkspaceId?: string;
  readonly expectedAddonId?: string;
  readonly fetch?: typeof fetch;
  readonly decodeWebhookPayload?: typeof decodeWebhookPayload<WebhookEventName>;
  readonly jobOptions?: JobOptionsOverride;
  readonly webhookLeaseMs?: number;
  readonly onError?: AddonErrorReporter;
  readonly trustIncomingRequestId?: boolean;
  /** Pace Clockify requests per workspace across requests, webhooks and jobs. Defaults to 40 per second. */
  readonly requestBudget?: RequestBudgetOptions;
  /** Receive structured events: requests, Clockify calls, rate limits, lifecycle, webhooks, migrations and uninstall cleanup. They never hold tokens or bodies. */
  readonly observe?: AddonObserver;
  /** Resolve a verified application session to a transient signed component token. */
  readonly verifySession?: (
    request: AddonRequest,
  ) => string | undefined | Promise<string | undefined>;
}

export class InstallationRemoved extends Error {
  static {
    brandClass(this, "InstallationRemoved");
  }
}

/** The status that answers a request whose handler threw this error. */
export const statusOf = (error: unknown) =>
  error instanceof InstallationRemoved ||
  (error instanceof Error && error.cause instanceof InstallationRemoved)
    ? 401
    : 500;

export type WaitUntil = (task: Promise<unknown>) => void;

/**
 * A request's client checks the fence before each write. A job's client checks that its run owns the job before every
 * request it sends: a first send, a repeat, or a changed follow-up such as a report with hidden amounts. It also waits
 * out a rate-limited read, and the time until the token of a new installation works.
 */
export type Fence =
  | { readonly kind: "request"; readonly check: () => Promise<void> }
  | ({
      readonly kind: "job";
      /** Wait without a place among the running jobs. */
      readonly pause?: (ms: number) => Promise<void>;
    } & RequestOwner);
export const continuation = Symbol("waitUntil");

export type ContextRequest = AddonRequest & {
  readonly [continuation]?: WaitUntil;
  readonly [arrival]?: number;
};

export function errorReporter(onError: AddonErrorReporter = logAddonError): AddonErrorReporter {
  const own = takesOwnErrors(onError);
  // The result goes back to `reportAddonError`, which hears when an asynchronous reporter fails.
  return (error, { source, request, job, workspaceId }) =>
    onError(own ? error : redactClockifyError(error), {
      source,
      ...(job !== undefined && { job }),
      ...(workspaceId !== undefined && { workspaceId }),
      ...(request && { request: { method: request.method, path: request.path, headers: {} } }),
    });
}

function emptyWorkspace(workspaceId: string) {
  return new Proxy(Object.freeze({ workspaceId }), {
    get(target, key) {
      if (typeof key !== "string" || key === "workspaceId" || key === "then" || key === "toJSON")
        return Reflect.get(target, key);
      throw new BridgeGuardError("Declare this Clockify operation in the handler's uses.");
    },
  }) as BridgeWorkspace<Uses>;
}

export function services(
  definition: Definition,
  plan: AddonPlan,
  stores: AddonStores,
  jobs: JobService,
  env: RuntimeEnv & { readonly parentOrigin: string },
  kit: Kit,
  budget: RequestBudget,
  observe: (event: AddonEvent) => void,
  // A parameter of type `never` would make `ReturnType<typeof services>` any.
  declared: object,
) {
  const outside = declared as never;
  const variables = operatorValues(definition.variables, env.variables);
  const { key } = definition;
  const { publicKey, parentOrigin, developer, developerWorkspaceId, localEmulatorOrigin } = env;
  const parser = env.parser ?? createClockifySignatureParser(key, { publicKey });
  const onError = errorReporter(env.onError);
  const now = env.now ?? (() => Date.now());
  const verification = {
    parser: reportingParser(
      parser,
      (error) => reportAddonError(onError, error, { source: "router" }),
      now,
    ),
    expectedAddonId: env.expectedAddonId,
    expectedWorkspaceId: env.expectedWorkspaceId ?? (developer ? developerWorkspaceId : undefined),
  };
  const publicOrigin = plan.manifest.baseUrl;
  const origins = { parentOrigin, developer, developerWorkspaceId, localEmulatorOrigin };
  const credentials = linkCredentials(plan.links, env.codec, stores.db !== undefined, now);

  function verifyOrigins(claims: ClockifyAddonClaims, request: AddonRequest) {
    const { workspaceId, addonId, backendUrl, reportsUrl, ptoUrl } = claims;
    if (
      claims.sub !== key ||
      !workspaceId?.trim() ||
      !addonId?.trim() ||
      !backendUrl ||
      !reportsUrl
    )
      return;
    try {
      return serviceOrigins({ ...origins, workspaceId, backendUrl, reportsUrl, ptoUrl });
    } catch (error) {
      const mode = developer ? " in developer mode" : "";
      const message = `The request was signed for ${backendUrl}, outside parent origin ${parentOrigin}${mode}. Match the parent origin and developer mode to the Clockify environment.`;
      reportAddonError(onError, new Error(message, { cause: error }), {
        source: "router",
        request,
      });
      return;
    }
  }

  /**
   * The settings of an installation. When an update of the add-on does not take a value that an admin saved, the setting
   * reads its default, the saved value stays stored, and the owner of the add-on hears of it once.
   */
  async function savedSettings(
    workspaceId: string,
    own: WorkspaceData,
    saved: Readonly<Record<string, unknown>> | undefined,
  ) {
    const { values, unfit } = settingValues(plan.managed, saved);
    for (const setting of unfit) {
      if (await own.get(KIT_COLLECTIONS.unfitSettings, setting.id)) continue;
      // Of several instances only one makes the record, and it outlives a restart.
      const made = await own.put(KIT_COLLECTIONS.unfitSettings, setting.id, setting.reason, {
        expectedRevision: 0,
      });
      const message = `${unfitText(setting)} Workspace ${workspaceId} saved it. The add-on uses the default there until an admin saves another value, and it keeps the saved one.`;
      if (made.ok) reportAddonError(onError, new AddonStorageError(message), { source: "storage" });
    }
    return values;
  }

  /** `time` is the time of the request that gets the first client. The runs of the jobs that it starts have none. */
  function binding(
    workspaceId: string,
    addonId: string,
    viewer?: string,
    writes?: SentWrites,
    time?: RequestTime,
  ) {
    async function client(spec: OperationList, componentToken?: string, fence?: Fence) {
      if (!spec.uses?.length) return emptyWorkspace(workspaceId);
      const record = !componentToken && (await stores.installations.load(workspaceId, addonId));
      let tokenSource: TokenSource;
      if (componentToken) tokenSource = { kind: "viewer", componentToken };
      else if (record) tokenSource = { kind: "installation", record };
      else throw new InstallationRemoved("The installation is no longer available.");
      const run = fence?.kind === "job" ? fence : undefined;
      const budgeted = budget.wrap(workspaceId, env.fetch, {
        // It asks before each dispatch, after the wait in line, so the guard needs no other question before a write.
        ...(run ? { owner: run } : { time }),
      });
      const connect = async (source: TokenSource) => {
        const { workspace } = await createClockifyBridgeClient({
          ...origins,
          parser,
          tokenSource: source,
          expectedWorkspaceId: workspaceId,
          expectedAddonId: addonId,
          scopeGuard: plan.policy.guard(spec),
          fetch: budgeted,
          writeFence: run ? undefined : fence?.check,
          writes: run ? undefined : writes,
          repeatFence: run?.check,
        });
        return workspace;
      };
      const workspace = await connect(tokenSource);
      // A person or Clockify waits for the answer of a request, so only a job waits for the token.
      if (!run || !record) return time && !run ? timedClient(workspace, time) : workspace;
      const reconnect = async (current: Connection<typeof workspace>) => {
        const latest = await stores.installations.load(workspaceId, addonId);
        // Without an installation the fence refuses the next send.
        if (!latest) return current;
        const { authToken: token, installedAt } = latest;
        return token === current.token
          ? { ...current, installedAt }
          : {
              workspace: await connect({ kind: "installation", record: latest }),
              token,
              installedAt,
            };
      };
      return awaitActivation(
        { workspace, token: record.authToken, installedAt: record.installedAt },
        reconnect,
        now,
        run.pause ?? ((ms) => sleepOrAbort(ms, [])),
      );
    }
    /**
     * Storage is bound to the installation generation read here (or the one the caller already
     * checked), so a write that outlives an uninstall and a reinstall is refused.
     */
    return async function bind(
      spec: OperationList,
      fence?: Fence,
      saved?: Values,
      generation?: string,
    ) {
      // A caller that passes both the accepted settings and the checked generation needs no read.
      const [clockify, current] = await Promise.all([
        client(spec, fence ? undefined : viewer, fence),
        saved && generation !== undefined ? null : stores.settings.load(workspaceId, addonId),
      ]);
      // An empty generation matches no installation: without one, every write is refused.
      const bound = generation ?? current?.generation ?? "";
      const own = kit.own(workspaceId, addonId, bound);
      return {
        clockify,
        settings: saved ?? (await savedSettings(workspaceId, own, current?.values)),
        links: links(workspaceId, addonId, bound),
        storage: kit.data(workspaceId, addonId, bound),
        secrets: addonSecrets(own, workspaceId, addonId, env.codec, stores.db !== undefined),
        outside,
        variables,
        now,
      };
    };
  }

  const subjectKey = (id: string, subject: string) => id + ":" + subject;
  const isFeed = (id: string) => plan.links.some((route) => route.id === id && route.spec.feed);

  /** The last revocation of the page links of a subject. */
  const revocationOf = async (own: WorkspaceData, id: string, subject: string) =>
    (await own.get<{ id: string }>(KIT_COLLECTIONS.pageLinks, subjectKey(id, subject)))?.value.id;

  /**
   * Inside a handler, links are sealed and feed nonces written under the bound generation, like
   * `ctx.storage`; `app.links` outside a handler uses the current one.
   */
  function links(workspaceId: string, addonId: string, bound?: string): AddonLinks {
    return {
      async url(id, { subject, expiresIn }) {
        const nonce = isFeed(id) ? crypto.randomUUID() : undefined;
        const current = await stores.settings.load(workspaceId, addonId);
        // A feed bound to a generation that is gone goes on to the kit, which refuses and reports its write.
        if (!current && (nonce === undefined || bound === undefined))
          throw new InstallationRemoved("The installation is no longer available.");
        const generation = bound ?? current!.generation;
        const own = kit.own(workspaceId, addonId, generation);
        const path = await credentials.seal({
          id,
          workspaceId,
          addonId,
          generation,
          subject,
          expiresIn,
          ...(nonce ? { nonce } : { revocation: await revocationOf(own, id, subject) }),
        });
        if (nonce)
          await own.put(KIT_COLLECTIONS.feedLinks, subjectKey(id, subject), {
            nonce,
          });
        return publicOrigin + path;
      },
      async revoke(id, { subject }) {
        if (!plan.links.some((route) => route.id === id))
          throw new AddonDefinitionError(`Unknown link ${id}.`);
        const own = kit.own(workspaceId, addonId, bound);
        if (isFeed(id)) return own.delete(KIT_COLLECTIONS.feedLinks, subjectKey(id, subject));
        await own.put(KIT_COLLECTIONS.pageLinks, subjectKey(id, subject), {
          id: crypto.randomUUID(),
        });
        return true;
      },
    };
  }

  async function linkContext(
    request: ContextRequest,
    route: LinkRoute,
    credential: string,
    writes: SentWrites,
  ): Promise<LinkContext<Uses> | undefined> {
    const claims = await credentials.open(credential, route.id);
    if (!claims) return;
    const { workspaceId, addonId, generation, subject, expiresAt } = claims;
    if ((await stores.installations.getStatus(workspaceId, addonId, generation)) !== "ACTIVE")
      return;
    const own = kit.own(workspaceId, addonId);
    if (claims.nonce === undefined) {
      if ((await revocationOf(own, route.id, subject)) !== claims.revocation) return;
    } else {
      const current = await own.get<{ nonce?: unknown }>(
        KIT_COLLECTIONS.feedLinks,
        subjectKey(route.id, subject),
      );
      if (current?.value.nonce !== claims.nonce) return;
    }
    const time = requestTime("person", request);
    const bind = binding(workspaceId, addonId, undefined, writes, time);
    jobs.resumeSetup({ workspaceId, addonId }, bind, request[continuation]);
    return {
      workspaceId,
      addonId,
      subject,
      expiresAt,
      request,
      publicOrigin,
      db: stores.db,
      ...(await bind(route.spec, undefined, undefined, generation)),
      jobs: jobs.forInstallation(
        { workspaceId, addonId },
        bind,
        request[continuation],
        route.path,
        writes,
      ),
    };
  }

  function installationJobs(
    identity: { readonly workspaceId: string; readonly addonId: string },
    waitUntil?: WaitUntil,
  ) {
    return jobs.forInstallation(
      identity,
      binding(identity.workspaceId, identity.addonId),
      waitUntil,
    );
  }

  type Identity = { readonly workspaceId: string; readonly addonId: string };
  /** Start the job that sets up a new installation. See `JobService.startSetup`. */
  const startSetup = (identity: Identity, waitUntil?: WaitUntil) =>
    jobs.startSetup(identity, binding(identity.workspaceId, identity.addonId), waitUntil);
  /** Start the set-up of an installation again when it did not finish. */
  const resumeSetup = (identity: Identity, waitUntil?: WaitUntil, shared?: boolean) =>
    jobs.resumeSetup(identity, binding(identity.workspaceId, identity.addonId), waitUntil, shared);

  async function context(
    request: ContextRequest,
    claims: ClockifyLifecycleMatchedClaims,
    handler: OperationList,
    {
      viewer,
      writes,
      time,
      acceptedSettings,
      generation,
      writeFence: handlerFence,
      route = bare(request.path),
    }: {
      viewer?: string;
      /** Learns what the handler changed: the writes that it sent to Clockify, and a job that it started. */
      writes?: SentWrites;
      /** The time that the request has for its answer. Without it, nobody waits. */
      time?: RequestTime;
      acceptedSettings?: Values;
      /** The installation generation the caller already checked; storage binds to it. */
      generation?: string;
      writeFence?: () => Promise<void>;
      /** The declared path, with its `:name` segments. */
      route?: string;
    } = {},
  ): Promise<HandlerContext<Uses>> {
    const { workspaceId, addonId } = claims;
    const bind = binding(workspaceId, addonId, viewer, writes, time);
    jobs.resumeSetup({ workspaceId, addonId }, bind, request[continuation]);
    return {
      workspaceId,
      addonId,
      claims,
      request,
      publicOrigin,
      parentOrigin,
      db: stores.db,
      ...(await bind(
        handler,
        handlerFence && { kind: "request", check: handlerFence },
        acceptedSettings,
        generation,
      )),
      jobs: jobs.forInstallation(
        { workspaceId, addonId },
        bind,
        request[continuation],
        route,
        writes,
      ),
    };
  }
  return {
    plan,
    definition,
    env,
    stores,
    context,
    installationJobs,
    startSetup,
    resumeSetup,
    links,
    linkContext,
    verification,
    verifyOrigins,
    publicOrigin,
    parentOrigin,
    onError,
    kit,
    now,
    observe,
    outside,
    variables: variables as Readonly<Record<string, string>>,
  };
}

export type Services = ReturnType<typeof services>;
