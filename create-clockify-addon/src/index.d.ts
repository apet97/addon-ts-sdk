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

type SpecJob = Hook & {
  readonly concurrency?: "parallel" | "one-per-job" | "one-per-workspace";
  readonly kind?: string;
  readonly oneOpenPerWorkspace?:
    boolean | readonly string[] | { readonly job: string };
  readonly initial?: string;
  readonly states?: readonly string[];
  readonly open?: readonly string[];
  readonly moves?: Named<readonly string[]>;
  readonly kinds?: Named<{
    readonly from: readonly string[];
    readonly running: string;
    readonly succeeded: string;
    readonly failed: string;
    readonly interrupted: string;
  }>;
};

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
    | { type: "USER_DROPDOWN_MULTIPLE"; value: readonly string[] }
    | {
        type: "DROPDOWN_SINGLE";
        value: string;
        allowedValues: readonly string[];
      }
    | {
        type: "DROPDOWN_MULTIPLE";
        value: readonly string[];
        allowedValues: readonly string[];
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
    readonly settings: readonly Setting[];
  })[];
};

export interface AddonSpec extends Pages {
  readonly $schema?: string;
  readonly specVersion: 2;
  readonly key: string;
  readonly name: string;
  readonly runtime: ClockifyAddonRuntime;
  readonly store: "memory" | "sqlite" | "postgres" | "d1";
  readonly schemaVersion?: "1.2" | "1.3" | "1.4" | "1.5" | "1.5.1" | "1.6";
  readonly minimalSubscriptionPlan?: CreateClockifyAddonOptions["plan"];
  readonly description?: string;
  readonly iconPath?: string;
  readonly scopes?: readonly string[];
  readonly acceptUnverifiedOperations?: readonly string[];
  readonly components?: Named<Component>;
  readonly webhooks?: Named<
    Hook & {
      readonly events: string | readonly string[];
      readonly path?: string;
      readonly mode?: "reconcile" | "once";
    }
  >;
  readonly settings?:
    | (Hook & Pages & { readonly kind: "hosted"; readonly path?: string })
    | { readonly kind?: "managed"; readonly tabs: readonly Tab[] };
  readonly lifecycle?: {
    readonly installed?: Hook;
    readonly deleted?: Named<never>;
    readonly statusChanged?: Hook;
    readonly settingsUpdated?: Hook;
  };
  readonly jobs?: Named<SpecJob>;
  readonly migrations?: readonly {
    readonly version: number;
    readonly description?: string;
    readonly statements: readonly (
      | string
      | {
          readonly sql: string;
          readonly params: readonly (string | number | null)[];
        }
      | Readonly<Record<"d1" | "postgres" | "sqlite", string>>
    )[];
  }[];
}

export interface AddonSpecOptions {
  readonly directory?: string;
  /** A spec object or a path. By default, read addon.spec.json in the project directory. */
  readonly spec?: AddonSpec | string;
  readonly specFile?: string;
  readonly operations?: readonly CatalogEntry[];
}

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
  options?: AddonSpecOptions,
): Promise<AddonSpecReport>;
