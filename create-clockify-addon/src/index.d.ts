export type ClockifyAddonRuntime = "node" | "worker";
export type ClockifyAddonFeatureSet = "all" | "minimal";

export interface CreateClockifyAddonOptions {
  readonly directory: string;
  readonly runtime: ClockifyAddonRuntime;
  readonly features: ClockifyAddonFeatureSet;
  readonly sdkSpec?: string;
  readonly schemaVersion?: "1.5" | "1.5.1" | "1.6";
  readonly key?: string;
  readonly name?: string;
  readonly plan?: "FREE" | "BASIC" | "STANDARD" | "PRO" | "ENTERPRISE";
}

export type ScaffoldClockifyAddonOptions = CreateClockifyAddonOptions;

export function scaffoldClockifyAddon(
  options: CreateClockifyAddonOptions,
): Promise<string>;

export type AddonSpecErrorCode =
  | "E_SPEC_SCHEMA"
  | "E_STORE_RUNTIME"
  | "E_JOBS_MEMORY"
  | "E_OPERATION_UNKNOWN"
  | "E_OPERATION_UNREACHABLE"
  | "E_OPERATION_UNVERIFIED"
  | "E_OPTIN_INVALID"
  | "E_AUDIT_BRIDGE"
  | "E_SCOPE_MISSING"
  | "E_SCOPE_UNUSED"
  | "E_WEBHOOK_EVENT_UNKNOWN"
  | "E_JOB_STATES"
  | "E_HANDLER_DELETE_CLOCKIFY"
  | "E_MISSING_HANDLER"
  | "E_UNUSED_HANDLER"
  | "E_GENERATED_DRIFT"
  | "E_SPEC_PEER"
  | "E_SPEC_TARGET";

export class AddonSpecError extends Error {
  constructor(code: AddonSpecErrorCode, item: string, reason: string);
  readonly code: AddonSpecErrorCode;
  readonly item: string;
  readonly reason: string;
}

type CatalogEntry = {
  readonly operation: string;
  readonly method: string;
  readonly path: string;
  readonly service: string;
  readonly addonScope:
    | {
        readonly status: "recorded" | "documented";
        readonly scope: string;
        readonly cassette?: string;
      }
    | { readonly status: "unreachable"; readonly reason: string }
    | { readonly status: "unverified" };
};

type Named<T> = Readonly<Record<string, T>>;
type List<T> = readonly [T, ...T[]];
type Without<K extends string> = { readonly [P in K]?: never };
type Hook = { readonly uses?: readonly string[] };
type Route = Hook & {
  readonly path?: string;
  readonly accessLevel?: "EVERYONE" | "ADMINS";
};
type Pages = {
  readonly actions?: Named<Route & { readonly start?: string }>;
  readonly views?: Named<Route>;
};
type Component = Route &
  Pages & {
    readonly label?: string;
    readonly iconPath?: string;
    readonly options?: Named<unknown>;
  } & (
    | {
        readonly type: "widget";
        readonly width?: number;
        readonly height?: number;
      }
    | {
        readonly type:
          | "sidebar"
          | "timeoff.tab"
          | "schedule.tab"
          | "approvals.tab"
          | "reports.tab"
          | "activity.tab"
          | "team.tab"
          | "projects.tab"
          | "invoices.action"
          | "timeentries.action.uiblocks";
        readonly width?: never;
        readonly height?: never;
      }
  );

type WebhookEvent =
  | "APPROVAL_REQUEST_STATUS_UPDATED"
  | "ASSIGNMENT_CREATED"
  | "ASSIGNMENT_DELETED"
  | "ASSIGNMENT_PUBLISHED"
  | "ASSIGNMENT_UPDATED"
  | "BALANCE_UPDATED"
  | "BILLABLE_RATE_UPDATED"
  | "CLIENT_DELETED"
  | "CLIENT_UPDATED"
  | "COST_RATE_UPDATED"
  | "EXPENSE_CREATED"
  | "EXPENSE_DELETED"
  | "EXPENSE_RESTORED"
  | "EXPENSE_UPDATED"
  | "INVOICE_UPDATED"
  | "LIMITED_USERS_ADDED_TO_WORKSPACE"
  | "NEW_APPROVAL_REQUEST"
  | "NEW_CLIENT"
  | "NEW_INVOICE"
  | "NEW_PROJECT"
  | "NEW_TAG"
  | "NEW_TASK"
  | "NEW_TIME_ENTRY"
  | "NEW_TIMER_STARTED"
  | "PROJECT_DELETED"
  | "PROJECT_UPDATED"
  | "TAG_DELETED"
  | "TAG_UPDATED"
  | "TASK_DELETED"
  | "TASK_UPDATED"
  | "TIME_ENTRY_DELETED"
  | "TIME_ENTRY_RESTORED"
  | "TIME_ENTRY_SPLIT"
  | "TIME_ENTRY_UPDATED"
  | "TIME_OFF_REQUEST_APPROVED"
  | "TIME_OFF_REQUEST_REJECTED"
  | "TIME_OFF_REQUEST_STARTED"
  | "TIME_OFF_REQUEST_UPDATED"
  | "TIME_OFF_REQUEST_WITHDRAWN"
  | "TIME_OFF_REQUESTED"
  | "TIMER_STOPPED"
  | "USER_ACTIVATED_ON_WORKSPACE"
  | "USER_DEACTIVATED_ON_WORKSPACE"
  | "USER_DELETED_FROM_WORKSPACE"
  | "USER_EMAIL_CHANGED"
  | "USER_GROUP_CREATED"
  | "USER_GROUP_DELETED"
  | "USER_GROUP_UPDATED"
  | "USER_JOINED_WORKSPACE"
  | "USER_UPDATED"
  | "USERS_INVITED_TO_WORKSPACE";

type Table = {
  readonly oneOpenPerWorkspace?:
    boolean | readonly string[] | { readonly job: string };
  readonly initial: string;
  readonly states?: readonly string[];
  readonly open: readonly string[];
  readonly moves: Named<readonly string[]>;
  readonly kinds: Named<{
    readonly from: readonly string[];
    readonly running: string;
    readonly succeeded: string;
    readonly failed: string;
    readonly interrupted: string;
  }>;
};

type SpecJob = Hook & {
  readonly concurrency?: "parallel" | "one-per-job" | "one-per-workspace";
  /** Start the job once per period for each active installation. */
  readonly every?: "hour" | "day";
  readonly kind?: string;
} & (Table | Without<keyof Table>);

type Setting = Readonly<
  {
    id: string;
    name: string;
    accessLevel?: Route["accessLevel"];
    description?: string;
    placeholder?: string;
    key?: string;
    required?: boolean;
    copyable?: boolean;
    readOnly?: boolean;
  } & (
    | { type: "NUMBER"; value: number }
    | { type: "CHECKBOX"; value: boolean }
    | { type: "TXT" | "LINK" | "USER_DROPDOWN_SINGLE"; value: string }
    | { type: "USER_DROPDOWN_MULTIPLE"; value: List<string> }
    | { type: "DROPDOWN_SINGLE"; value: string; allowedValues: List<string> }
    | {
        type: "DROPDOWN_MULTIPLE";
        value: List<string>;
        allowedValues: List<string>;
      }
  )
>;

type Section = {
  readonly id: string;
  readonly header?: string | { readonly title: string };
};
type Tab = Section & {
  readonly name: string;
  readonly settings?: readonly Setting[];
  readonly groups?: readonly (Section & {
    readonly title: string;
    readonly description?: string;
    readonly settings: List<Setting>;
  })[];
};

interface Spec extends Pages {
  readonly $schema?: string;
  readonly specVersion: 2;
  readonly key: string;
  readonly name: string;
  readonly schemaVersion?: "1.2" | "1.3" | "1.4" | "1.5" | "1.5.1" | "1.6";
  readonly minimalSubscriptionPlan?: CreateClockifyAddonOptions["plan"];
  readonly description?: string;
  readonly iconPath?: string;
  readonly scopes?: readonly string[];
  readonly acceptUnverifiedOperations?: readonly string[];
  readonly components?: Named<Component>;
  readonly webhooks?: Named<
    Hook & {
      readonly events: WebhookEvent | List<WebhookEvent>;
      readonly path?: string;
      readonly mode?: "reconcile" | "once";
    }
  >;
  readonly settings?:
    | (Hook & Pages & { readonly kind: "hosted"; readonly path?: string })
    | (Without<"path" | "uses" | "actions" | "views"> & {
        readonly kind?: "managed";
        readonly tabs: List<Tab>;
      });
  readonly lifecycle?: {
    readonly installed?: Hook;
    readonly deleted?: Named<never>;
    readonly statusChanged?: Hook;
    readonly settingsUpdated?: Hook;
  };
}

type Migration = {
  readonly version: number;
  readonly description?: string;
  readonly statements: List<
    | string
    | {
        readonly sql: string;
        readonly params: readonly (string | number | null)[];
      }
    | Readonly<Record<"d1" | "postgres" | "sqlite", string>>
  >;
};

type Target<R, S, J = SpecJob, M = Migration> = {
  readonly runtime: R;
  readonly store: S;
  readonly jobs?: Named<J>;
  readonly migrations?: readonly M[];
};

export type AddonSpec = Spec &
  (
    | Target<ClockifyAddonRuntime, "memory", never, never>
    | Target<"node", "sqlite" | "postgres">
    | Target<"worker", "d1">
  );

export interface AddonSpecOptions {
  readonly directory?: string;
  /** A spec object or a path. By default, read addon.spec.json in the project directory. */
  readonly spec?: AddonSpec | string;
}

export interface DoctorOptions extends AddonSpecOptions {
  /** Preview against this catalog instead of the one in the installed @apet97/clockify115-sdk. */
  readonly operations?: readonly CatalogEntry[];
}

/** An explicit dependency spec replaces that dependency on regeneration. A blank string is refused. */
export interface GenerateFromSpecOptions extends AddonSpecOptions {
  readonly sdkSpec?: string;
  readonly clientSpec?: string;
  readonly testkitSpec?: string;
  readonly creatorSpec?: string;
}

export interface AddonSpecReport {
  readonly directory: string;
  readonly handlers: readonly string[];
  readonly scopes: readonly string[];
  readonly manifest: Named<unknown> & {
    readonly name: string;
    readonly key: string;
    readonly scopes: readonly string[];
    readonly baseUrl: string;
  };
}

export function generateFromSpec(
  options?: GenerateFromSpecOptions,
): Promise<AddonSpecReport>;
export function checkGeneratedAddon(
  options?: AddonSpecOptions,
): Promise<AddonSpecReport>;
export function doctorAddonSpec(
  options?: DoctorOptions,
): Promise<AddonSpecReport>;

export interface ReadinessOptions {
  /** The project directory. Defaults to the current directory. */
  readonly directory?: string;
  /** Run npm audit on production dependencies. Defaults to true. */
  readonly audit?: boolean;
  /** Stop the checks and their processes. The call then rejects with the abort reason. */
  readonly signal?: AbortSignal;
}

export interface ReadinessCheck {
  readonly id: string;
  readonly status: "pass" | "warn" | "fail" | "skip";
  readonly message: string;
  /** The published Marketplace guidance the check enforces, or a note that its budget is local. */
  readonly guidance?: string;
}

/** The published Marketplace guidance for each readiness check ID. */
export const readinessGuidance: Readonly<Record<string, string>>;

export interface ScopeCheckOptions {
  /** The project directory. Defaults to the current directory. */
  readonly directory?: string;
  /** Return undefined instead of refusing when the project cannot load typescript. */
  readonly optional?: boolean;
}

export interface ScopeFinding {
  readonly code:
    | "E_CALL_UNDECLARED"
    | "E_OPERATION_UNUSED"
    | "E_CALL_DYNAMIC"
    | "E_SCOPE_MISSING"
    | "E_SCOPE_UNUSED";
  /** The handler slot, or the scope for a scope finding. */
  readonly item: string;
  readonly operation?: string;
  /** The file and line of the call. */
  readonly at?: string;
  /** The handlers involved are still the generated stubs. `--check` reports these without failing; readiness fails. */
  readonly stub?: true;
  readonly message: string;
}

export interface ScopeReport {
  readonly directory: string;
  /** True when every call is declared, every declared operation is called and the scopes are exactly those the calls need. */
  readonly ok: boolean;
  readonly scopes: {
    readonly declared: readonly string[];
    readonly required: readonly string[];
  };
  /** Each handler slot, with a link page and its submit handler together. */
  readonly slots: Readonly<
    Record<
      string,
      {
        readonly files: readonly string[];
        readonly declared: readonly string[];
        readonly calls: readonly string[];
      }
    >
  >;
  readonly findings: readonly ScopeFinding[];
}

/**
 * Compare the Clockify calls that the code in src reaches from each handler, through helpers, aliases and casts,
 * with the operations its spec declares, and the scopes those calls need with the manifest scopes.
 */
export function checkAddonScopes(
  options: ScopeCheckOptions & { readonly optional: true },
): Promise<ScopeReport | undefined>;
export function checkAddonScopes(
  options?: ScopeCheckOptions,
): Promise<ScopeReport>;

export interface ReadinessReport {
  readonly directory: string;
  /** True when no check failed. */
  readonly ready: boolean;
  readonly checks: readonly ReadinessCheck[];
}

/** Check the spec, source, plan, deployment files, runtime behavior in the emulator and dependencies. */
export function checkAddonReadiness(
  options?: ReadinessOptions,
): Promise<ReadinessReport>;

export type StudioEvent =
  | { readonly type: "restarting"; readonly file: string }
  | { readonly type: "failed"; readonly message: string }
  | { readonly type: "stopped"; readonly message: string }
  | { readonly type: "unwatched"; readonly message: string }
  | { readonly type: "readiness"; readonly report: ReadinessReport };

export interface StudioOptions {
  /** The project directory. Defaults to the current directory. */
  readonly directory?: string;
  /** Loopback port. Defaults to 4747. Zero picks a free port. */
  readonly port?: number;
  /** Called after each restart, failure, readiness report and watch error. */
  readonly onEvent?: (event: StudioEvent) => void;
}

export interface Studio {
  /** The Studio page. The add-on and the emulator share its origin. */
  readonly url: string;
  /** Stop watching, stop the add-on and remove its temporary store. */
  close(): Promise<void>;
}

/** Serve the add-on, its pages and the Clockify emulator on one loopback origin, with lifecycle, webhook, job and readiness controls. Restarts after each change in src or the project files. */
export function startAddonStudio(options?: StudioOptions): Promise<Studio>;
