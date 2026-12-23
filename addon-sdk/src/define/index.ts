import type { AddonScopeOperation } from "@apet97/clockify115-sdk/addon-scopes";
import { snapshot } from "./common";
import { buildPlan, type AddonPlan, type CompileOptions } from "./compile";
import type { RuntimeEnv } from "./context";
import {
  resolveDefinition,
  type AddonDefinition,
  type AuthorInput,
  type Definition,
} from "./definition";
import { instantiate, type AddonInstance } from "./instance";
import type { ManagedSettings } from "./settings";
import type { Allowed, UnverifiedOperation } from "./policy";

export { AddonDefinitionError, type JsonOf, type JsonValue } from "./common";
export { json, httpResponse, HttpError, type JsonResult, type HttpResult } from "./responses";
export {
  isDay,
  readBody,
  readQuery,
  type InputDeclaration,
  type InputType,
  type InputValues,
  type PathParams,
  type TimeWindow,
} from "./inputs";
export {
  COMPLETE_LIST,
  csv,
  dayWindow,
  entryHours,
  entryMilliseconds,
  hoursToMilliseconds,
  listAll,
  projectNames,
  round,
  timeEntriesIn,
  workspaceCurrency,
  type EntryOptions,
  type EntryType,
} from "./reports";
export { clockHourIn } from "./days";
export {
  dayOff,
  type DayOff,
  type DaysOff,
  type HolidayRow,
  type TimeOffRow,
  type WorkingPerson,
} from "./day-off";
export { inputRefusalOf } from "../clockify115/input-refusal";
export {
  billableAmount,
  entryFingerprint,
  isAdmin,
  userNames,
  viewerCalendar,
  type AssumedCalendar,
  type ViewerCalendar,
} from "./helpers";
export {
  distinctNames,
  isWorkspaceAdmin,
  projectManagers,
  teamManagers,
  type Managers,
  type Person,
} from "./people";
export {
  currentRecord,
  deliveredEntry,
  recordOrGone,
  type EntryDelivery,
  type RecordDelivery,
} from "./deliveries";
export type {
  Deliver,
  DeliveryAnswer,
  DeliveryMessage,
  DeliveryResult,
  LostAnswer,
} from "./deliver";
export { forEachRecord } from "./each";
export {
  planImport,
  type ImportPiece,
  type ImportPlan,
  type ImportPlanInput,
  type ImportedPiece,
} from "./import-plan";
export type { AddonSecrets } from "./secrets";
export { workedDays, workShifts, type WorkShift } from "./shifts";
export { parseCsv, parseTime, type ParsedCsv, type ParsedTime } from "./parse";
export { stopTimer, type StopTimerResult } from "./timers";
export {
  writeOnce,
  type FreshRead,
  type WriteNotNeeded,
  type WriteOnceOptions,
  type WriteOnceResult,
} from "./writes";
export type { AddonPlan, CompileOptions } from "./compile";
export type { RuntimeEnv } from "./context";
export type {
  AddonDefinition,
  ComponentAsset,
  DeletedContext,
  InstalledContext,
  LifecycleContext,
  Store,
} from "./definition";
export {
  component,
  webhook,
  action,
  view,
  hostedSettings,
  handlersFor,
  job,
  linkPage,
  type ComponentContext,
  type HandlerContext,
  type QueryValue,
  type RouteInputs,
  type HandlerResponse,
  type HandlerResult,
  type WebhookContext,
} from "./handlers";
export type { AddonInstance } from "./instance";
export {
  DEFAULT_LINK_EXPIRY_SECONDS,
  FEED_KEY_PARAMETER,
  LINK_HEADER,
  MAX_LINK_EXPIRY_SECONDS,
  type AddonLinks,
  type Link,
  type LinkContext,
} from "./links";
export {
  defineProjection,
  type Projection,
  type ProjectionChange,
  type ProjectionEvent,
  type ProjectionFilter,
  type ProjectionReconciled,
  type ProjectionSpec,
} from "./projections";
export type { ProjectedEntry, ProjectionField } from "./projection-rules";
export {
  OUTSIDE_LOCAL_ORIGIN,
  OutsideAddressError,
  operatorVariables,
  variableProblems,
  type OutsideAddress,
  type OutsideDeclaration,
  type OutsideDeclarations,
  type OutsideService,
  type OutsideServices,
  type OutsideVariable,
  type TypedOutsideService,
  type VariableDeclarations,
  type WithOutside,
  type WithVariables,
} from "./outside";
export type { JobPeriod, ScheduleOutcome } from "./schedules";
export {
  type AddonJobContext,
  type AddonJobs,
  type JobOptionsOverride,
  type StartOptions,
} from "./jobs";
export type { Uses, UnverifiedOperation } from "./policy";
export {
  managedSettings,
  checkbox,
  dropdown,
  dropdownMultiple,
  text,
  number,
  link,
  userDropdown,
  userDropdownMultiple,
  tab,
  group,
  header,
  EMPTY_TEXT_SETTING_VALUE,
  type ManagedSettings,
  type SettingsValues,
} from "./settings";
export type { AddonStores } from "./storage";
export type {
  DataItem,
  DataWrite,
  InstallMigration,
  InstallMigrationContext,
  JobProgress,
  WebhookFailure,
  WorkspaceData,
} from "./kit";
export type { ReplayOutcome } from "./webhooks";
export {
  CLOCKIFY_WORKSPACE_REQUEST_LIMIT,
  DEFAULT_REQUESTS_PER_SECOND,
  type RequestBudgetOptions,
} from "./budget";
export { jsonLogger, type AddonEvent, type AddonMetrics, type AddonObserver } from "./observe";

type SyncOptions = CompileOptions & { readonly operations: readonly AddonScopeOperation[] };
type LazyOptions = CompileOptions & { readonly operations?: undefined };

export interface CompiledAddon {
  readonly definition: Definition;
  /** Supplying the operation catalog makes compilation synchronous. No database is opened. */
  compile(options: SyncOptions): AddonPlan;
  compile(options?: LazyOptions): Promise<AddonPlan>;
  compile(options: CompileOptions): AddonPlan | Promise<AddonPlan>;
  /** Create a fresh router and initialize storage, migrations and job recovery. */
  instantiate(env?: RuntimeEnv): Promise<AddonInstance>;
  /** Reuse startup for the same options object and select it for calls without options. */
  ready(options?: RuntimeEnv): Promise<AddonInstance>;
  /** Dispatch on the selected instance or bind a handler to an explicit environment. */
  fetchHandler(request: Request): Promise<Response>;
  fetchHandler(options?: RuntimeEnv): (request: Request) => Promise<Response>;
}

/**
 * Compile one immutable definition for either runtime. Maps supply route IDs.
 * Raw handlers and builder callbacks infer the declared settings and each handler's operations.
 * Use handlersFor(settings) to type helpers declared outside the definition.
 */
export function defineAddon<
  const T extends ManagedSettings | undefined = undefined,
  const A extends UnverifiedOperation = never,
  const C extends Allowed<NoInfer<A>> = never,
  const M extends Allowed<NoInfer<A>> = never,
  const G extends object = object,
  const H extends object = object,
>(input: AuthorInput<T, A, C, M, G, H>): CompiledAddon {
  return compiled(resolveDefinition(input as AddonDefinition));
}

/**
 * Under this name a tool that wraps a compiled add-on, to see what it does, keeps its wrapper. `redefineAddon` puts it
 * around the new add-on too. Without it the tool sees nothing of an add-on that `checkInvariants` runs.
 */
const WRAPPER = Symbol.for("clockify-addon-sdk.wrapper");
type Wrapped = CompiledAddon & { readonly [WRAPPER]?: (addon: CompiledAddon) => CompiledAddon };

/**
 * The same add-on with other parts: the migrations of an earlier release, another store, or jobs that a tool watches.
 * Use it and not `defineAddon({ ...addon.definition })`. A compiled definition already holds the webhooks and the job
 * of its projection, and defineAddon adds them.
 */
export function redefineAddon(
  addon: CompiledAddon,
  changes: Partial<Omit<Definition, "projections">>,
): CompiledAddon {
  const again = compiled(snapshot({ ...addon.definition, ...changes }));
  return (addon as Wrapped)[WRAPPER]?.(again) ?? again;
}

function compiled(definition: Definition): CompiledAddon {
  function compile(options: SyncOptions): AddonPlan;
  function compile(options?: LazyOptions): Promise<AddonPlan>;
  function compile(options: CompileOptions): AddonPlan | Promise<AddonPlan>;
  function compile(options: CompileOptions = {}) {
    if (options.operations) return buildPlan(definition, options);
    return Promise.resolve().then(() => buildPlan(definition, options));
  }
  const instances = new WeakMap<RuntimeEnv, Promise<AddonInstance>>();
  let current: Promise<AddonInstance> | undefined;
  const pending: { promise: Promise<AddonInstance> }[] = [];
  function getInstance(env: RuntimeEnv) {
    let instance = instances.get(env);
    if (!instance) {
      instance = instantiate(definition, env).catch((error: unknown) => {
        instances.delete(env);
        throw error;
      });
      instances.set(env, instance);
    }
    return instance;
  }
  function ready(env?: RuntimeEnv) {
    const active = current ?? pending.at(-1)?.promise;
    if (!env && active) return active;
    const startup = { promise: getInstance(env ?? {}) };
    pending.push(startup);
    void startup.promise.then(
      () => {
        const index = pending.indexOf(startup);
        if (index < 0) return;
        current = startup.promise;
        pending.splice(0, index + 1);
      },
      () => {
        const index = pending.indexOf(startup);
        if (index >= 0) pending.splice(index, 1);
      },
    );
    return startup.promise;
  }
  function fetchHandler(request: Request): Promise<Response>;
  function fetchHandler(options?: RuntimeEnv): (request: Request) => Promise<Response>;
  function fetchHandler(input?: Request | RuntimeEnv) {
    if (input instanceof Request) return ready().then((app) => app.fetchHandler(input));
    return async (request: Request) =>
      (await (input ? getInstance(input) : ready())).fetchHandler(request);
  }
  return Object.freeze({
    definition,
    compile,
    ready,
    fetchHandler,
    instantiate: (env: RuntimeEnv = {}) => instantiate(definition, env),
  });
}
