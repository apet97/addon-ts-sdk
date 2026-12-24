import { handleFetchRequest } from "../adapters/fetch";
import { ClockifyAddon } from "../clockify/clockify-addon";
import { createClockifyRequestIdMiddleware } from "../clockify/clockify-observability";
import { reportAddonError } from "../shared/addon";
import type { AddonRequest } from "../shared/request";
import type { AddonResponse } from "../shared/response";
import { addStrictTransportSecurity, withResponseHeaders } from "../shared/response-headers";
import { sql } from "../stores/sql";
import { registerPages } from "./browser";
import { registerLinks, type AddonLinks } from "./links";
import { AddonDefinitionError, requireParentOrigin } from "./common";
import { buildPlan, type AddonPlan } from "./compile";
import {
  continuation,
  errorReporter,
  services,
  statusOf,
  type RuntimeEnv,
  type Services,
  type WaitUntil,
} from "./context";
import type { Definition } from "./definition";
import { startRunners, type JobService } from "./jobs";
import { registerLifecycle, type Router } from "./lifecycle";
import { migrateApplication, openStores, type AddonStores } from "./storage";
import { registerWebhooks, type ReplayOutcome } from "./webhooks";
import { createRequestBudget } from "./budget";
import { sharedRequestBudget } from "./shared-budget";
import { checkInstallMigrations, openKit, upgradeInstallation, type WebhookFailure } from "./kit";
import { rotateKey } from "./key-rotation";
import { openOutside } from "./outside";
import { bare, createMetrics, type AddonEvent, type AddonMetrics } from "./observe";
import { arrival } from "./request-time";
import {
  runSchedules,
  SCHEDULE_CLOCK_STEP_MS,
  SCHEDULE_MARGIN_MS,
  type JobPeriod,
  type ScheduleOutcome,
} from "./schedules";

type Identity = { readonly workspaceId: string; readonly addonId: string };

export class AddonInstance extends ClockifyAddon<AddonPlan["manifest"]> {
  declare readonly manifest: AddonPlan["manifest"];
  readonly stores: AddonStores;
  readonly jobs: JobService;
  /** Jobs that start once per period for each active installation. */
  readonly schedules: readonly { readonly job: string; readonly every: JobPeriod }[];
  private readonly adapter: Parameters<typeof handleFetchRequest>[2];
  private readonly scheduler: (now?: number, waitUntil?: WaitUntil) => Promise<ScheduleOutcome[]>;
  private readonly linksFor: (workspaceId: string, addonId: string) => AddonLinks;
  private readonly runtime: Services;
  private readonly replay: ReturnType<typeof registerWebhooks>;
  private readonly counters: ReturnType<typeof createMetrics>;

  constructor(runtime: Services, jobs: JobService, counters: ReturnType<typeof createMetrics>) {
    const { plan, stores, onError, env, observe } = runtime;
    super(plan.manifest, undefined, { onError });
    this.stores = stores;
    this.jobs = jobs;
    this.adapter = { maxBodyBytes: env.maxBodyBytes, onError };
    addStrictTransportSecurity(this, plan.manifest.baseUrl);
    this.schedules = plan.machines.flatMap(({ name, spec }) =>
      spec.every ? [{ job: name, every: spec.every }] : [],
    );
    this.scheduler = async (now, waitUntil = () => undefined) => {
      if (!stores.db) return [];
      // The queries of the check itself count too.
      jobs.roomOf(waitUntil);
      return runSchedules(stores.db, plan.machines, {
        ...(now === undefined
          ? { at: (env.now ?? Date.now)(), marginMs: SCHEDULE_MARGIN_MS }
          : { at: now, marginMs: SCHEDULE_CLOCK_STEP_MS }),
        jobsFor: (identity) => runtime.installationJobs(identity, waitUntil),
        ...(jobs.setup !== undefined && {
          setup: {
            job: jobs.setup,
            resume: (identity, shared) => runtime.resumeSetup(identity, waitUntil, shared),
          },
        }),
        onError,
      });
    };
    this.runtime = runtime;
    this.counters = counters;
    this.use(createClockifyRequestIdMiddleware({ trustIncoming: env.trustIncomingRequestId }));
    this.use(async (request, next) => {
      const started = performance.now();
      const result = await next({ ...request, [arrival]: started } as AddonRequest);
      observe({
        type: "request",
        method: request.method,
        path: bare(request.path),
        status: result.status ?? 200,
        durationMs: Math.round(performance.now() - started),
      });
      return result;
    });
    this.use(async (request, next) => {
      if (!jobs.accepting) return { status: 503 };
      try {
        return await next(request);
      } catch (error) {
        const status = statusOf(error);
        if (status === 401) return { status };
        reportAddonError(onError, error, { source: "router", request });
        return { status, body: "Internal Server Error" };
      }
    });
    this.registerHealthEndpoint("/healthz", async () => {
      await stores.db?.run(sql("SELECT 1 FROM clockify_installations LIMIT 0"));
      return jobs.accepting;
    });
    registerLifecycle(this, runtime);
    registerPages(this, runtime);
    registerLinks(this, runtime);
    this.replay = registerWebhooks(this, runtime);
    this.linksFor = runtime.links;
  }

  /** Counters of requests, Clockify calls, rate limits, webhooks, lifecycle events, migrations and uninstall cleanup since startup. */
  metrics(): AddonMetrics {
    return this.counters.snapshot();
  }

  /**
   * Rows of every table in the database that hold the workspace's ID in any column (limited to the
   * add-on where the table has `addon_id`), by table, including the installation itself. The tables
   * come from the database's catalogue. Empty after a clean uninstall. Rejects when the catalogue
   * cannot be read.
   */
  residualData(identity: Identity): Promise<Record<string, number>> {
    return this.runtime.kit.residual(identity.workspaceId, identity.addonId);
  }

  /**
   * Webhook deliveries of one installation whose handler threw or answered 5xx, each until an attempt succeeds. A start
   * of the add-on and each new failure delete those older than 30 days.
   */
  failedWebhooks(identity: Identity): Promise<WebhookFailure[]> {
    return this.runtime.kit.failures(identity.workspaceId, identity.addonId);
  }

  /**
   * Run each kept failed delivery again through the same deduplication. An answer of 2xx removes it. On Workers, give
   * the `waitUntil` of the invocation, so that a job that a handler starts can end.
   */
  async replayWebhooks(
    identity: Identity,
    { waitUntil }: { readonly waitUntil?: WaitUntil } = {},
  ): Promise<ReplayOutcome[]> {
    // The queries of the replay count too, as in `runSchedules`.
    if (waitUntil) this.jobs.roomOf(waitUntil);
    return this.replay(identity.workspaceId, identity.addonId, waitUntil);
  }

  /** Run pending install migrations for every stored installation. Startup does this once. Returns the failures, which are also reported. */
  async migrateInstallations(): Promise<
    { workspaceId: string; addonId: string; error: unknown }[]
  > {
    const { kit, definition, stores, observe, onError } = this.runtime;
    const failures = [];
    if (!definition.installMigrations?.length) return [];
    for (const [workspaceId, addonId] of await kit.installations()) {
      try {
        await upgradeInstallation(
          kit,
          definition.installMigrations,
          stores.db,
          workspaceId,
          addonId,
          (version, outcome) => observe({ type: "migration", workspaceId, version, outcome }),
        );
      } catch (error) {
        reportAddonError(onError, error, { source: "storage", workspaceId });
        failures.push({ workspaceId, addonId, error });
      }
    }
    return failures;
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

  /**
   * Start each due scheduled job, and each set-up of an installation that has not finished. The Node runtime calls this
   * on a timer and a Worker from its cron trigger. When your own scheduler calls it, give `now`, the time for which it
   * planned the call: then no job starts before its period ends. Without `now` a job can start up to a minute early,
   * because such calls are late by a different time each time.
   */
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
  checkInstallMigrations(definition.installMigrations);
  const counters = createMetrics();
  const observer = options.observe;
  const observe = (event: AddonEvent) => {
    counters.record(event);
    if (!observer) return;
    const failed = (error: unknown) => reportAddonError(report, error, { source: "router" });
    try {
      // One that sends the event to a service is asynchronous, and nothing waits for it.
      void Promise.resolve(observer(event) as unknown).catch(failed);
    } catch (error) {
      failed(error);
    }
  };
  const outside = await openOutside(definition.outside, options, definition.variables);
  const stores = await openStores(definition, options, report);
  const kit = await openKit(
    stores.db,
    options.now ?? Date.now,
    async (w, a, generation) => (await stores.installations.getStatus(w, a, generation)) !== null,
    (error) => reportAddonError(report, error, { source: "storage" }),
  );
  // After openKit, whose migrations create the shared budget table.
  const budget = createRequestBudget(options.requestBudget, {
    observe,
    shared: sharedRequestBudget(stores.db, options.requestBudget?.shared),
  });
  const jobs = await startRunners(
    stores.db,
    plan.machines,
    { now: options.now, ...options.jobOptions },
    report,
    kit,
    observe,
    { lostAnswer: definition.delivery?.lostAnswer, target: outside.target },
    typeof definition.onInstalled === "object" ? definition.onInstalled.start : undefined,
  );
  await migrateApplication(definition, stores.db, options.now);
  // Finish the cleanup of uninstalls whose purge failed: delete rows of installations that no longer exist. After a
  // repair of the add-on no webhook fails, so only a start then forgets the old ones.
  try {
    await kit.sweep();
    await kit.forgetOldFailures();
  } catch (error) {
    reportAddonError(report, error, { source: "storage" });
  }
  // Before a job or a request reads a token. A failure leaves both keys in use.
  try {
    await rotateKey(stores.db, options.codec, report);
  } catch (error) {
    reportAddonError(report, error, { source: "storage" });
  }
  await jobs.repairInterrupted();
  const instance = new AddonInstance(
    services(definition, plan, stores, jobs, options, kit, budget, observe, outside.services),
    jobs,
    counters,
  );
  await instance.migrateInstallations();
  return instance;
}
