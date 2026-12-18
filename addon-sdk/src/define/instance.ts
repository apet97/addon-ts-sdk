import { handleFetchRequest } from "../adapters/fetch";
import { ClockifyAddon } from "../clockify/clockify-addon";
import { createClockifyRequestIdMiddleware } from "../clockify/clockify-observability";
import { reportAddonError } from "../shared/addon";
import type { AddonRequest } from "../shared/request";
import type { AddonResponse } from "../shared/response";
import { addResponseHeaders, withResponseHeaders } from "../shared/response-headers";
import { sql } from "../stores/sql";
import { registerPages } from "./browser";
import { registerLinks, type AddonLinks } from "./links";
import { AddonDefinitionError, requireParentOrigin } from "./common";
import { buildPlan, type AddonPlan } from "./compile";
import {
  continuation,
  errorReporter,
  InstallationRemoved,
  services,
  type RuntimeEnv,
  type Services,
  type WaitUntil,
} from "./context";
import type { Definition } from "./definition";
import { startRunners, type JobService } from "./jobs";
import { registerLifecycle, type Router } from "./lifecycle";
import { migrateApplication, openStores, type AddonStores } from "./storage";
import { registerWebhooks } from "./webhooks";
import { runSchedules, type JobPeriod, type ScheduleOutcome } from "./schedules";

const HSTS_MAX_AGE_SECONDS = 31_536_000;

export class AddonInstance extends ClockifyAddon<AddonPlan["manifest"]> {
  declare readonly manifest: AddonPlan["manifest"];
  readonly stores: AddonStores;
  readonly jobs: JobService;
  /** Jobs that start once per period for each active installation. */
  readonly schedules: readonly { readonly job: string; readonly every: JobPeriod }[];
  private readonly adapter: Parameters<typeof handleFetchRequest>[2];
  private readonly scheduler: (now?: number, waitUntil?: WaitUntil) => Promise<ScheduleOutcome[]>;
  private readonly linksFor: (workspaceId: string, addonId: string) => AddonLinks;

  constructor(runtime: Services, jobs: JobService) {
    const { plan, stores, onError, env } = runtime;
    super(plan.manifest, undefined, { onError });
    this.stores = stores;
    this.jobs = jobs;
    this.adapter = { maxBodyBytes: env.maxBodyBytes, onError };
    if (plan.manifest.baseUrl.startsWith("https:"))
      addResponseHeaders(this, (response) => ({
        ...response,
        headers: {
          ...response.headers,
          "strict-transport-security": `max-age=${HSTS_MAX_AGE_SECONDS}`,
        },
      }));
    this.schedules = plan.machines.flatMap(({ name, spec }) =>
      spec.every ? [{ job: name, every: spec.every }] : [],
    );
    this.scheduler = (now = (env.now ?? Date.now)(), waitUntil) =>
      runSchedules(
        stores.db,
        plan.machines,
        (identity) => runtime.installationJobs(identity, waitUntil),
        now,
      );
    this.use(createClockifyRequestIdMiddleware({ trustIncoming: env.trustIncomingRequestId }));
    this.use(async (request, next) => {
      if (!jobs.accepting) return { status: 503 };
      try {
        return await next(request);
      } catch (error) {
        if (
          error instanceof InstallationRemoved ||
          (error instanceof Error && error.cause instanceof InstallationRemoved)
        )
          return { status: 401 };
        reportAddonError(onError, error, { source: "router", request });
        return { status: 500, body: "Internal Server Error" };
      }
    });
    this.registerHealthEndpoint("/healthz", async () => {
      await stores.db?.run(sql("SELECT 1 FROM clockify_installations LIMIT 0"));
      return jobs.accepting;
    });
    registerLifecycle(this, runtime);
    registerPages(this, runtime);
    registerLinks(this, runtime);
    registerWebhooks(this, runtime);
    this.linksFor = runtime.links;
  }

  /** Send HSTS for one year, the Marketplace minimum, on every response when the public origin uses HTTPS. */
  override async handle(request: AddonRequest): Promise<AddonResponse> {
    return withResponseHeaders(this, await super.handle(request));
  }

  /** Attach the continuation to this request only. A cached Worker can handle concurrent requests. */
  readonly fetchHandler = (request: Request, waitUntil?: WaitUntil): Promise<Response> => {
    if (!waitUntil) return handleFetchRequest(this, request, this.adapter);
    const scoped: Router = Object.create(this);
    scoped.handle = (req) => this.handle(Object.assign(req, { [continuation]: waitUntil }));
    return handleFetchRequest(scoped, request, this.adapter);
  };

  /** Start each due scheduled job. The Node runtime calls this on a timer and a Worker from its cron trigger. */
  runSchedules(
    options: { readonly now?: number; readonly waitUntil?: WaitUntil } = {},
  ): Promise<ScheduleOutcome[]> {
    return this.scheduler(options.now, options.waitUntil);
  }

  /** Signed links for one installation, for tools and tests outside a handler. */
  links(identity: { readonly workspaceId: string; readonly addonId: string }): AddonLinks {
    return this.linksFor(identity.workspaceId, identity.addonId);
  }

  shutdown(): Promise<void> {
    return this.jobs.shutdown();
  }
}

export async function instantiate(definition: Definition, env: RuntimeEnv) {
  const options = { ...env, parentOrigin: requireParentOrigin(env.parentOrigin) };
  const plan = await buildPlan(definition, options);
  const lease = options.webhookLeaseMs;
  if (lease !== undefined && (!Number.isSafeInteger(lease) || lease < 1))
    throw new AddonDefinitionError("webhookLeaseMs must be a positive integer.");
  const report = errorReporter(options.onError);
  const stores = await openStores(definition, options, report);
  const jobs = await startRunners(
    stores.db,
    plan.machines,
    { now: options.now, ...options.jobOptions },
    report,
  );
  await migrateApplication(definition, stores.db, options.now);
  await jobs.repairInterrupted();
  return new AddonInstance(services(definition, plan, stores, jobs, options), jobs);
}
