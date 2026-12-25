export type ClockifyAddonRuntime = "node" | "worker";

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
  | "E_WEBHOOK_EVENTS"
  | "E_WEBHOOK_MODE"
  | "E_JOB_STATES"
  | "E_DECISION_CONTRADICTED"
  | "E_HANDLER_DELETE_CLOCKIFY"
  | "E_HANDLER_INSTALL_CLOCKIFY"
  | "E_MISSING_HANDLER"
  | "E_UNUSED_HANDLER"
  | "E_GENERATED_DRIFT"
  | "E_SPEC_PEER"
  | "E_SHAPE"
  | "E_SPEC_TARGET"
  | "E_IMPACT"
  | "E_WORKFLOW"
  | "E_WORKFLOW_UNAPPROVED"
  | "E_WORKFLOW_UNDECIDED"
  | "E_WORKFLOW_FINDINGS"
  | "E_WORKFLOW_APPROVAL"
  | "E_SCOPE_CHECK_UNAVAILABLE"
  | "E_DEPLOY";

/**
 * A code that a command prints or puts into a message, and that no `code` field of these types has. The README says
 * what to do for each.
 */
export type AddonMessageCode =
  | "E_APPROVAL_STALE"
  | "E_INVARIANTS_IMPORT"
  | "E_INVARIANTS_LINT"
  | "E_INVARIANTS_LOAD"
  | "E_INVARIANTS_NOT_COMPARED"
  | "E_INVARIANTS_OPTION"
  | "E_INVARIANTS_SETUP"
  | "E_INVARIANTS_TYPES"
  | "E_INVARIANTS_UNKNOWN_PART"
  | "E_MIGRATION_FAILS"
  | "E_NOT_READY"
  | "E_PLANTED"
  | "E_PLANTED_BUG"
  | "E_PLANTED_NONE"
  | "E_PLANTED_TEST"
  | "E_PLANTED_TIME"
  | "E_PLANTED_UNSTABLE"
  | "E_TWIN_REFUSAL"
  | "E_TWIN_STAND_IN";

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
type InputKind =
  "string" | "date" | "number" | "integer" | "boolean" | "string[]";
/** The fields that a caller sends, by name, with the kind of each. A `?` marks one that can be missing. */
type Inputs = Named<InputKind | `${InputKind}?`>;
type Pages = {
  readonly actions?: Named<
    Route & {
      readonly query?: Inputs;
      readonly body?: Inputs;
      readonly start?: string;
      /** Who calls the action when no page of the add-on does. The proposal shows it. */
      readonly calledBy?: string;
      /** Why every member may change what belongs to another person with the action. The proposal shows it. */
      readonly forOthers?: string;
    }
  >;
  readonly views?: Named<Route & { readonly query?: Inputs }>;
};
/** A page that anyone with its address can open, without a Clockify token. */
type Link = Hook & {
  readonly title?: string;
  readonly path?: string;
  readonly submit?: boolean;
  readonly feed?: boolean;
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
  /** Start the job once per period for each active installation, counted from the check that started its last run. */
  readonly every?:
    | "minute"
    | "5 minutes"
    | "10 minutes"
    | "15 minutes"
    | "20 minutes"
    | "30 minutes"
    | "hour"
    | "day";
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
    | { type: "NUMBER"; value: number; fractions?: boolean }
    | { type: "CHECKBOX"; value: boolean }
    | { type: "TXT" | "LINK"; value?: string }
    | { type: "USER_DROPDOWN_SINGLE"; value: string }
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
  readonly minimalSubscriptionPlan?:
    "FREE" | "BASIC" | "STANDARD" | "PRO" | "ENTERPRISE";
  readonly description?: string;
  readonly iconPath?: string;
  /** An SVG file in the project. The add-on serves it at `iconPath`. */
  readonly icon?: string;
  readonly links?: Named<Link>;
  readonly scopes?: readonly string[];
  readonly acceptUnverifiedOperations?: readonly string[];
  /** The answers to the questions that the request leaves open, by decision ID. See `decisionPoints`. */
  readonly decisions?: Readonly<Record<string, SpecDecision>>;
  /** The questions of this add-on that are not among the decisions, by ID. */
  readonly questions?: Named<SpecQuestion>;
  /** Each service outside Clockify that the add-on talks to, by ID. */
  readonly outside?: Named<OutsideService>;
  /** The variables that the operator sets for the add-on itself, by name. */
  readonly variables?: Named<OperatorVariable>;
  readonly components?: Named<Component>;
  readonly webhooks?: Named<
    Hook & {
      readonly events: WebhookEvent | List<WebhookEvent>;
      readonly path?: string;
      readonly mode?: "reconcile" | "once";
      /** The events that the check asks for and the add-on leaves out on purpose, each with the reason. */
      readonly without?: Readonly<Partial<Record<WebhookEvent, string>>>;
    }
  >;
  readonly settings?:
    | (Hook & Pages & { readonly kind: "hosted"; readonly path?: string })
    | (Without<"path" | "uses" | "actions" | "views"> & {
        readonly kind?: "managed";
        readonly tabs: List<Tab>;
      });
  readonly lifecycle?: {
    readonly installed?: { readonly start?: string };
    readonly deleted?: Named<never>;
    readonly statusChanged?: Hook;
    readonly settingsUpdated?: Hook;
  };
}

/** A service outside Clockify. Say in `sends` or `reads` what crosses, for the person who approves it. */
export interface OutsideService {
  /** Fixed by the author, set by the operator in a variable, or typed by a person in the add-on. */
  readonly address:
    | { readonly url: string }
    | { readonly variable: string }
    | { readonly typedBy: "ADMINS" | "EVERYONE" };
  readonly sends?: readonly string[];
  readonly reads?: readonly string[];
  /** Example answers for the tests and the local host, as text or JSON, by a part of the path of a call. */
  readonly answers?: Named<unknown>;
  readonly variables?: Named<OperatorVariable>;
}

/** A variable that the operator sets. The add-on does not start while it is missing or malformed. */
export interface OperatorVariable {
  readonly type: "secret" | "email" | "text";
  readonly description: string;
}

/**
 * One recorded answer. A default is the author's choice, not the requester's, and needs a reason. With `open` nobody
 * decided yet, and `choice` is what the code does now.
 */
export type SpecDecision =
  | {
      readonly choice: string;
      readonly by: "answered" | "open";
      readonly reason?: string;
    }
  | {
      readonly choice: string;
      readonly by: "defaulted";
      readonly reason: string;
    };

/** A question of the add-on's own, with what each answer means by option ID, and where its answer stands. */
export type SpecQuestion = SpecDecision & {
  readonly question: string;
  readonly options: Readonly<Record<string, string>>;
};

/**
 * When a decision point applies: every condition holds. All of them read the spec except `words`, which
 * needs a word of the point in the request.
 */
export interface DecisionRule {
  /** A handler's `uses` names one of these operations. */
  readonly uses?: readonly string[];
  /** Only for `uses`: a webhook handler does not count. */
  readonly outsideWebhooks?: true;
  /** Only for `uses`: the list of entries that a handler needs to stop a timer does not count. */
  readonly outsideStops?: true;
  /** A webhook receives one of these events. */
  readonly events?: readonly string[];
  /** A view or an action takes a `date` input. */
  readonly dates?: true;
  /** A handler or an input has "week" in its name. */
  readonly weeks?: true;
  /** The add-on has tables of its own. */
  readonly stores?: true;
  /** The add-on has a page or a link. */
  readonly pages?: true;
  /** The add-on has a job. */
  readonly jobs?: true;
  /** A job on a schedule calls Clockify, or one of these operations, itself or through a projection. */
  readonly scheduled?: true | readonly string[];
  /** A webhook or a job on a schedule calls one of these operations, so nobody watches the call. */
  readonly unattended?: readonly string[];
  /** The add-on sends data to an outside service that it does not read. */
  readonly sends?: true;
  /** People can change settings or records of the add-on: it has settings, or an action that does more than start a job. */
  readonly saves?: true;
  /** The settings form in Clockify has a number field that a person can change. */
  readonly numberFields?: true;
  /** The settings form in Clockify has no such field, so no setting of the spec gives a figure. */
  readonly unmeasured?: true;
  /** No number setting and no input of a view or an action is a budget, so nobody gives the add-on one. */
  readonly noBudget?: true;
  /** The request names a product, such as Cloudflare, that the runtime and the store of the spec do not use. */
  readonly platform?: true;
  /** The request has one of the point's words. */
  readonly words?: true;
}

/**
 * A question with more than one valid reading of a request, which no test of the add-on can answer. It
 * applies when one of its rules holds. A word of the request can raise a question. No word answers or
 * removes one.
 */
export interface DecisionPoint {
  readonly id: string;
  readonly group:
    | "hosting"
    | "periods"
    | "people"
    | "money"
    | "limits"
    | "settings"
    | "records"
    | "delivery"
    | "request";
  readonly question: string;
  readonly raisedBy: readonly DecisionRule[];
  /** The English words of a request that touch the point. Without them it depends on the spec alone. */
  readonly words?: RegExp;
  /** The words say nothing without the part of the spec that a rule names, so the proposal lists no risk for them. */
  readonly commonWords?: true;
  /** The proposal does not list the question among those that were not asked. */
  readonly unlisted?: true;
  /** Fixed example data that each option's `example` refers to. */
  readonly scene: string;
  readonly options: readonly {
    readonly id: string;
    readonly label: string;
    readonly example: string;
    /** The choice says nothing without a `reason`, also when the requester gave it. */
    readonly needsReason?: true;
    /** The option is newer than some approvals. A proposal lists it while the question is open, or when it is the answer. */
    readonly added?: true;
  }[];
  /** The default that an author can take when the requester did not answer, where one is defensible. */
  readonly suggestion?: { readonly choice: string; readonly reason: string };
}

export const decisionPoints: readonly DecisionPoint[];

/** Where one decision stands. It is listed when the spec or the request raises the question, or when an answer is on record. */
export interface DecisionReport {
  readonly id: string;
  readonly question: string;
  /** The spec or the request raises the question. */
  readonly required: boolean;
  /** The question is raised and has no entry, or its entry is `open`. */
  readonly open: boolean;
  /** The parts of the spec that raise the question. Empty when only the request does. */
  readonly triggers: readonly string[];
  readonly choice?: string;
  readonly by?: "answered" | "defaulted" | "open";
  readonly reason?: string;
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

type SpecProjection = {
  readonly source: "timeEntries";
  readonly fields?: readonly (
    "projectId" | "taskId" | "billable" | "description"
  )[];
  readonly running: boolean;
  readonly since?: { readonly days: number };
  readonly changed?: Hook;
  readonly reconciled?: Hook;
};

type Target<R, S, J = SpecJob, M = Migration, P = SpecProjection> = {
  readonly runtime: R;
  readonly store: S;
  readonly jobs?: Named<J>;
  readonly migrations?: readonly M[];
  /** One copy of the workspace's time entries, by its table name. */
  readonly projections?: Named<P>;
};

export type AddonSpec = Spec &
  (
    | Target<ClockifyAddonRuntime, "memory", never, never, never>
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
  /** The decisions that the spec and workflow/request.md raise, or that the spec records. The request workflow refuses an approval while one is open. */
  readonly decisions: readonly DecisionReport[];
  readonly manifest: Named<unknown> & {
    readonly name: string;
    readonly key: string;
    readonly scopes: readonly string[];
    readonly baseUrl: string;
  };
}

/**
 * A generated file or package.json entry that the project keeps, although the generator now writes it differently or no
 * longer writes it. Also a setting that is gone while a new one of its type came: workspaces keep what they saved for it.
 */
export interface KeptItem {
  /** The file name, or for example `package.json script dev` or `setting limit`. */
  readonly item: string;
  readonly message: string;
}

export interface GenerateReport extends AddonSpecReport {
  /** Each newer version is reported once. */
  readonly kept: readonly KeptItem[];
}

export function generateFromSpec(
  options?: GenerateFromSpecOptions,
): Promise<GenerateReport>;
/** The kinds of add-ons that a project can start from. */
export type ShapeName =
  | "team-report"
  | "threshold-alert"
  | "bulk-fix"
  | "import"
  | "scheduled-export";

/** A shape, with when to take it and when not. */
export interface ShapeRow {
  readonly name: ShapeName;
  readonly take: string;
  readonly leave: string;
}

/**
 * Create a working add-on from a shape in a new directory. Its spec names each question that a request must answer
 * with `by: "open"`. With `request`, it also writes workflow/request.md.
 */
export function createFromShape(
  options: Omit<GenerateFromSpecOptions, "spec" | "directory"> & {
    readonly directory: string;
    readonly shape: ShapeName;
    readonly key?: string;
    readonly name?: string;
    readonly request?: string;
  },
): Promise<
  GenerateReport & {
    readonly shape: ShapeName;
    /** The IDs of the open decisions and questions. */
    readonly open: readonly string[];
  }
>;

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
  /**
   * Run tests/invariants.test.ts of the project, and its other tests when a route gave the check itself no success.
   * Defaults to true.
   */
  readonly invariants?: boolean;
  /** Plant bugs and run the project's tests against each, which can take some minutes. Defaults to true. */
  readonly planted?: boolean;
  /** Called with each check as soon as its verdict is there. All checks together can take minutes. */
  readonly onCheck?: (check: ReadinessCheck) => void;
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
    | "E_HANDLER_DELETE_CLOCKIFY"
    | "E_HANDLER_INSTALL_CLOCKIFY"
    | "E_OPERATION_UNUSED"
    | "E_HANDLER_STUB"
    | "E_CALL_DYNAMIC"
    | "E_CALL_UNFOLLOWED"
    | "E_RAW_TIME_WINDOW"
    | "E_DECISION_CONTRADICTED"
    | "E_STALE_RESEND"
    | "E_PARTIAL_UPDATE"
    | "E_FIRST_PAGE"
    | "E_BARE_WRITE"
    | "E_HOURS_FRACTION"
    | "E_RECORD_UNNAMED"
    | "E_OTHER_STOPPED"
    | "E_OLDER_TIMERS"
    | "E_START_UNREAD"
    | "E_RAW_CLOCK"
    | "E_OUTSIDE_UNDECLARED"
    | "E_OUTSIDE_ADDRESS"
    | "E_OUTSIDE_UNUSED"
    | "E_OUTSIDE_SENDS"
    | "E_OUTSIDE_ANSWERS"
    | "E_ANSWER_UNREAD"
    | "E_RESULT_UNREAD"
    | "E_MESSAGE_ID"
    | "E_VARIABLE_UNDECLARED"
    | "E_RAW_SEND"
    | "E_DELIVERY_UNDECIDED"
    | "E_DELIVERY_UNSCHEDULED"
    | "E_ACTION_UNREACHABLE"
    | "E_ROWS_CUT"
    | "E_FIELD_EMPTY"
    | "E_DATE_TYPED"
    | "E_BODY_UNDECLARED"
    | "E_ROWS_UNSCOPED"
    | "E_SQL_VALUE"
    | "E_WORKER_GLOBAL"
    | "E_ROUNDED_AMOUNT"
    | "E_REPORT_ROW_ID"
    | "E_EXPENSE_UNITS"
    | "E_RAW_DAY_HOUR"
    | "E_RAW_CSV"
    | "E_PERSON_STATUS"
    | "E_TIME_TEXT"
    | "E_SCOPE_MISSING"
    | "E_SCOPE_UNUSED";
  /**
   * The handler slot, the scope for a scope finding, the file for E_WORKER_GLOBAL, or the part of the spec for a
   * delivery finding.
   */
  readonly item: string;
  readonly operation?: string;
  /** The decision ID, for E_DECISION_CONTRADICTED. */
  readonly decision?: string;
  /** The file and line of the call. */
  readonly at?: string;
  /** The handlers involved are still the generated stubs. `--check` reports these without failing; readiness fails. */
  readonly stub?: true;
  /** The spec has the decision with `by: "open"`. `--check` only counts it, also with `--strict`; readiness fails. */
  readonly open?: true;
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
  /** The npm packages, other than the kit and the client, whose code a handler runs. The check does not look inside them. */
  readonly packages: readonly string[];
  /** The outside services to which each job sends messages with `ctx.deliver`. */
  readonly messages: readonly {
    readonly job: string;
    readonly service: string;
    /** Whether a call can give `attempt`, with which a person sends a message again. */
    readonly again: boolean;
  }[];
  /**
   * The places where a job or a webhook that gets time entries or expenses makes a new record without `ctx.processRow`.
   * The check `records.alike` tries whether the add-on takes one for another one there.
   */
  readonly unkeyed: readonly {
    readonly item: string;
    readonly operation: string;
    readonly at: string;
    /** The records that the handler works on. */
    readonly records: readonly ("entry" | "expense")[];
  }[];
  /**
   * Each direct time-window call that a `// raw-time-window: <reason>` comment above it accepts, each read of the
   * process's clock that a `// raw-clock: <reason>` comment accepts, each product of hours under
   * `// hours-fraction: <reason>`, each read of a rounded report amount under `// rounded-amount: <reason>`, each
   * read of the `id` of a report row under `// report-row-id: <reason>`, each
   * amount of an expense times 100 under `// expense-units: <reason>`, each sum or difference with the start of a day
   * under `// raw-day-hour: <reason>`, each CSV file of its own under `// raw-csv: <reason>`, each send with `ctx.outside` under
   * `// raw-send: <reason>`, each start of another program under `// raw-program: <reason>`, each update under `// partial-update: <reason>`, each list call under
   * `// first-page: <reason>`, each write of a job or a webhook under `// bare-write: <reason>`, each read of the
   * running timers of a period alone under `// older-timers: <reason>`, each write behind a method under `// stale-resend: <reason>`, and each reading
   * against a decision under `// wide-window: <reason>` or `// running-timers: <reason>`.
   */
  readonly escapes: readonly {
    readonly code:
      | "E_RAW_TIME_WINDOW"
      | "E_OUTSIDE_UNDECLARED"
      | "E_PARTIAL_UPDATE"
      | "E_FIRST_PAGE"
      | "E_BARE_WRITE"
      | "E_STALE_RESEND"
      | "E_RAW_CLOCK"
      | "E_HOURS_FRACTION"
      | "E_ROUNDED_AMOUNT"
      | "E_REPORT_ROW_ID"
      | "E_EXPENSE_UNITS"
      | "E_RAW_DAY_HOUR"
      | "E_RAW_CSV"
      | "E_PERSON_STATUS"
      | "E_OLDER_TIMERS"
      | "E_DECISION_CONTRADICTED"
      | "E_RAW_SEND";
    readonly item: string;
    /** The operation of a Clockify call. */
    readonly operation?: string;
    readonly at: string;
    readonly reason: string;
    readonly message: string;
  }[];
}

/**
 * Compare the Clockify calls that the code in src reaches from each handler, through helpers, aliases and casts,
 * with the operations its spec declares, and the scopes those calls need with the manifest scopes. An operation
 * that a called kit or SDK helper uses counts, as that package's helper-operations.json lists it. A resource passed
 * to a function of the project counts as the resource that the call passes. A resource that the check
 * cannot name, or cannot follow to the call of a declared operation, is the finding E_CALL_UNFOLLOWED. A direct call
 * of an operation whose time window Clockify reads on the caller's clock is the finding E_RAW_TIME_WINDOW. A read of
 * the process's own clock (`Date.now()`, `new Date()` without an argument, `performance.timeOrigin`) in that code is
 * the finding E_RAW_CLOCK: a handler reads the time from `ctx.now()`. A read of `amount` of a detailed report row,
 * which Clockify rounds, is the finding E_ROUNDED_AMOUNT. A read of `id` of a
 * report group or row, which Clockify never sends, is the finding E_REPORT_ROW_ID. An expense whose `amount`, which Clockify takes in major
 * units, is a value times 100 is the finding E_EXPENSE_UNITS. Time added to or taken off the start of a local day,
 * which is wrong around a clock change, is the finding E_RAW_DAY_HOUR. An answer of the type text/csv that the code
 * writes without `csv(header, rows)` is the finding E_RAW_CSV. A comparison of a person's `status`, which stays ACTIVE for
 * a deactivated person, is the finding E_PERSON_STATUS, unless the code asks `users.list` for the people of one status. A time that is text and becomes a number with `+` or
 * `Number`, which gives NaN, is the finding E_TIME_TEXT.
 * A call that shows another reading than `decisions` in the spec records is the finding E_DECISION_CONTRADICTED:
 * the time zone that `ctx.days`, `dayWindow`, `startOfDayIn`, `localPeriod` or a report request gets against
 * `period.timeZone` (a `// wide-window: <reason>` comment accepts a window that only has to hold every entry), the first
 * day of a week in `localPeriod` or a report request against `period.weekStart`, and `rounding` and `archived` of a
 * report request against `period.rounding` and `records.archivedProjects`. The entry types that `timeEntriesIn` reads
 * count against `period.entryTypes`, and so do the rows of a detailed report when no code looks at their `type`. A read
 * of finished entries only counts against the choice `counted` of `period.runningTimers`: `timeEntriesIn` without
 * `running: true`, and an add-on whose only source of time is a report or a projection without timers. The clock in
 * place of the end that a timer lacks, or a read of timers that nothing looks for, counts against `skipped`. A value that
 * the code gets later is not judged.
 * A call to a host that does not go through `ctx.outside` or `ctx.deliver`, and a message to a service that the spec
 * does not declare, is the finding E_OUTSIDE_UNDECLARED, an address in the code E_OUTSIDE_ADDRESS, a body or a message
 * for a service without `sends` E_OUTSIDE_SENDS, a call of a service with `reads` but without an example in `answers`
 * E_OUTSIDE_ANSWERS, a declared service without a use E_OUTSIDE_UNUSED, a message to the Slack Web API without
 * `readAnswer` E_ANSWER_UNREAD, and a variable read from the environment E_VARIABLE_UNDECLARED.
 * A result of `ctx.deliver` that the code drops is the finding E_RESULT_UNREAD, and a message ID with the time or a
 * random part, which is another one in each call, E_MESSAGE_ID.
 * An update that a resend helper sends again with an old body, or after another Clockify call that ran since the last
 * read of the record, is the finding E_STALE_RESEND, a number of hours times the
 * length of an hour E_HOURS_FRACTION, and a direct call that changes whichever record is current E_RECORD_UNNAMED.
 * An update whose body leaves out a field that Clockify then resets is the finding E_PARTIAL_UPDATE, and a direct call
 * that reads the first page of a list, when no code asks for the next one, E_FIRST_PAGE. A write of a job or a
 * webhook that Clockify applies again each time that it comes, sent without a helper such as `writeOnce`, is the finding
 * E_BARE_WRITE.
 * A `stopTimer` in a project that never looks for the answer "other-stopped" is the finding E_OTHER_STOPPED.
 * A `timeEntriesIn` with `running: true` in an add-on that never calls `timeEntries.listInProgress` is the finding
 * E_OLDER_TIMERS: it misses each timer from before the period. So is an `entriesStartingIn` or `entriesInPeriod` of the
 * Clockify SDK where `period.runningTimers` is `counted`. It is none where `period.runningTimers` is `skipped`, and
 * where the handler edits entries and never uses the end of one.
 * A `ctx.jobs.start` whose answer nobody reads, although an open run can refuse it, is the finding E_START_UNREAD.
 * A query on a table with a `workspace_id` column that does not choose its rows by it is the finding E_ROWS_UNSCOPED.
 * A query with a value of a request in its text is the finding E_SQL_VALUE.
 * A form field that the `body` of its action does not declare is the finding E_BODY_UNDECLARED: the kit drops it.
 * In a Worker project, a global or an imported module that Node has and Workers do not, such as `Buffer`, is the finding E_WORKER_GLOBAL.
 */
export function checkAddonScopes(
  options: ScopeCheckOptions & { readonly optional: true },
): Promise<ScopeReport | undefined>;
export function checkAddonScopes(
  options?: ScopeCheckOptions,
): Promise<ScopeReport>;

/** A handler, its file and what runs it. */
export interface ImpactHandler {
  readonly handler: string;
  readonly file: string;
  /** What runs the handler, such as `webhook on NEW_TIME_ENTRY` or `job, every hour`. */
  readonly trigger: string;
}

export interface AddonImpact {
  readonly directory: string;
  /** False when a project could not be checked. Its `error` says why. */
  readonly ok: boolean;
  /** The drift report that named the operations. `unjudged` lists the operations with an inconclusive check, `unknown` the drifted ones that the installed client does not know. */
  readonly report?: {
    readonly file: string;
    readonly verdict: string;
    readonly unjudged: readonly string[];
    readonly unknown: readonly string[];
  };
  readonly operations: readonly {
    readonly operation: string;
    readonly request: string;
    readonly effect: string;
    readonly write: boolean;
    readonly scope: string;
    /** The drifted checks of the report. */
    readonly drift?: readonly string[];
  }[];
  readonly addons: readonly (
    | { readonly directory: string; readonly error: string }
    | {
        readonly directory: string;
        readonly key: string;
        readonly name: string;
        readonly uses: readonly (ImpactHandler & {
          readonly operation: string;
          /**
           * The file and line of the call, relative to the project. The SDK itself makes the calls that keep a
           * projection, so they have `addon.spec.json`, which declares it.
           */
          readonly at: string;
          /** The helper of the SDK or the kit that makes the call. */
          readonly via?: string;
          /** True when the helper calls the operation only for some inputs. */
          readonly may: boolean;
        })[];
        /** Operations in a handler's `uses` of which the tool found no call. Read the handler: it can still call them. */
        readonly declared: readonly {
          readonly handler: string;
          readonly operation: string;
        }[];
        /** Places that pick an operation by a computed name, so the operation is unknown. */
        readonly unresolved: readonly (ImpactHandler & {
          readonly at: string;
        })[];
      }
  )[];
}

/**
 * Find each handler and file line that uses the operations, in one project or in each project of a folder.
 * Give operations by name, or the path of a drift report of clockify-ts-sdk to take its drifted operations.
 */
export function findAddonImpact(
  options:
    | { readonly directory?: string; readonly operations: readonly string[] }
    | { readonly directory?: string; readonly report: string },
): Promise<AddonImpact>;
/** A bug that the kit planted in a copy of the add-on. */
export interface PlantedBug {
  /**
   * `platform`: a bug in one of the kit's helpers that the add-on calls. `code`: a comparison, period or length in the
   * add-on's own code. `declared`: a bug that the project lists in tests/planted.json.
   */
  readonly kind: "platform" | "code" | "declared";
  /** Where the add-on meets the bug, as `src/lib/hours.ts:12`. */
  readonly places: readonly string[];
  readonly bug: string;
  /** What a test must check to notice the bug. */
  readonly check: string;
}

export interface MissedBug extends PlantedBug {
  /** The case that no test brings the add-on into. */
  readonly why?: string;
  /** The lines of a test with the entry that is missing. */
  readonly example?: string;
  /** What somebody would see: an answer, a request to Clockify or a stored row, with and without the bug. */
  readonly difference?: {
    readonly what: string;
    readonly was?: string;
    readonly is?: string;
  };
}

export interface PlantedReport {
  readonly directory: string;
  /** True when a check noticed every tried bug that has an effect, and at least one of them. */
  readonly ok: boolean;
  /** The bugs to try. `tried` is smaller when the time limit ended the run. */
  readonly planned: number;
  readonly tried: number;
  readonly noticed: number;
  /** Bugs that no test and no invariant noticed. */
  readonly missed: readonly MissedBug[];
  /** Bugs that no test noticed and whose effect is hidden, because the answers in the test differ from run to run. */
  readonly undecided: readonly MissedBug[];
  /** Bugs that changed nothing that anybody could see in any test. They are not counted as missed. */
  readonly unseen: readonly MissedBug[];
  /** Comparisons that tests run, but never with a value exactly on the limit, and lengths that are always 0 in tests. */
  readonly untested: readonly PlantedSite[];
  /** Comparisons and lengths in src that no test runs. */
  readonly unreached: readonly PlantedSite[];
  /** Comparisons and lengths beyond the 20 that one run tries. */
  readonly untried: readonly PlantedSite[];
  /** With a time limit: the test files that had not passed when half of it was over. They took no part. */
  readonly slow: readonly string[];
  /** With a time limit: the places, as `src/lib/hours.ts:12`, whose bug only a file of `slow` could notice. */
  readonly onlySlow: readonly string[];
  /** True with `runtime: "worker"`: the check records what a test runs in Node, and nothing of what runs in a Worker. */
  readonly worker: boolean;
  /** The part of the bugs that this run tried. The numbers are about this part. */
  readonly part?: { readonly number: number; readonly of: number };
  /** Test files that were not used: they fail in an unchanged copy, or (`unstable`) do not always give the same result. */
  readonly skipped: readonly {
    readonly test: string;
    readonly output: string;
    readonly unstable?: true;
  }[];
  /** True while nobody ran `npm run answers`, so the generated tests/answers.test.ts compares nothing yet. */
  readonly unrecorded: boolean;
  /** Set by `create-clockify-addon --planted`, which then records the answers: their text, or why there are none. */
  readonly recorded?: { readonly shown: string } | { readonly failed: string };
  readonly ms: number;
}

/** A place in the add-on's own code where no bug was tried. */
export interface PlantedSite {
  /** The file and line, as `src/lib/hours.ts:12`. */
  readonly place: string;
  readonly code: string;
}

/**
 * Break the add-on on purpose and report each bug that its tests and invariants do not notice. The bugs go into a
 * temporary copy of the project: into the kit's helpers that the add-on calls, into at most 20 comparisons and
 * calculations with time in its own code, and those that tests/planted.json lists.
 */
export function checkPlantedBugs(options?: {
  readonly directory?: string;
  readonly signal?: AbortSignal;
  /**
   * End after this many seconds. The bugs that show a weak test most often are tried first, with the test files that
   * have passed in the first half of the time.
   */
  readonly within?: number;
  /** Try only this part of the bugs, such as `{ number: 1, of: 2 }`. All parts together try each bug once. */
  readonly part?: { readonly number: number; readonly of: number };
}): Promise<PlantedReport>;

/** The report as the lines that `create-clockify-addon --planted` prints. */
export function plantedLines(report: PlantedReport): string[];

export interface ReadinessReport {
  readonly directory: string;
  /** True when no check failed. */
  readonly ready: boolean;
  readonly checks: readonly ReadinessCheck[];
}

/**
 * Check the spec, source, plan, deployment files, runtime behavior in the emulator and dependencies. The check
 * `decisions` fails while a decision or a question of the spec is open, and lists the values of each one.
 * It warns about a question that the spec raises and that has no entry in it.
 */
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

export type HostRole =
  | "owner"
  | "admin"
  | "team_manager"
  | "project_manager"
  | "team_manager+project_manager"
  | "member";
export type HostPlan =
  "TRIAL" | "FREE" | "BASIC" | "STANDARD" | "PRO" | "ENTERPRISE";

export interface HostSwitches {
  readonly role?: HostRole;
  readonly plan?: HostPlan;
  /** Three-letter code of the workspace default currency. Defaults to USD. */
  readonly currency?: string;
  /** IANA time zone of the user and of component tokens. Defaults to UTC. */
  readonly timeZone?: string;
}

/** The add-on as `defineAddon` returns it. */
export interface HostedAddon {
  compile(options?: {
    readonly publicOrigin?: string;
  }): Promise<{ readonly manifest: object }>;
  instantiate(env: object): Promise<HostedInstance>;
}

export interface HostedInstance {
  fetchHandler(request: Request): Promise<Response>;
  runSchedules(options?: { readonly now?: number }): Promise<unknown[]>;
  residualData(identity: HostIdentity): Promise<Record<string, number>>;
  metrics(): object;
  shutdown(): Promise<void>;
}

export interface HostIdentity {
  readonly workspaceId: string;
  readonly addonId: string;
}

export interface LocalHostOptions extends HostSwitches {
  readonly addon: HostedAddon;
  /** Resolve the testkit and SDK packages, for example from a project. Defaults to import(). */
  readonly load?: (name: string) => Promise<unknown>;
  /** Defaults to an ephemeral port on 127.0.0.1. */
  readonly port?: number;
  /** `blocked` (default) refuses every non-loopback fetch in this process while the host runs. */
  readonly network?: "blocked" | "allowed";
  /** Chrome or Chromium for screenshots. Defaults to CHROME_PATH or the usual install locations. */
  readonly chrome?: string;
  /** The add-on's SQL database. Defaults to memory. */
  readonly db?: unknown;
  /** Encrypts the tokens and the secrets of the add-on. By default the host makes a key that ends with it. */
  readonly codec?: unknown;
  /** Operations to report as capabilities for the role and plan. */
  readonly operations?: readonly string[];
  /** Extra emulator records. */
  readonly seed?: object;
  readonly scenarios?: readonly string[];
  readonly jobOptions?: object;
}

export interface HostPage {
  readonly requests: readonly {
    readonly method: string;
    readonly url: string;
  }[];
  goto(url: string): Promise<void>;
  evaluate(expression: string): Promise<unknown>;
  waitFor(expression: string, timeoutMs?: number): Promise<void>;
  click(selector: string): Promise<void>;
  fill(selector: string, value: string): Promise<void>;
  text(selector?: string): Promise<string>;
  screenshot(): Promise<Uint8Array>;
}

export interface HostScreenshot<T = unknown> {
  readonly png: Uint8Array;
  readonly file?: string;
  /** The page text after `act`. */
  readonly text: string;
  readonly acted: T;
  /** Page requests without query strings. */
  readonly requests: readonly {
    readonly method: string;
    readonly url: string;
  }[];
  /** Origins outside the host that the page tried to reach. Empty when the page stayed local. */
  readonly outside: readonly string[];
}

export interface HostState extends HostSwitches {
  readonly origin: string;
  readonly identity: HostIdentity;
  readonly installation: "ACTIVE" | "INACTIVE" | "not installed";
  /** The plan's Feature flags, from the Clockify SDK plan matrix. */
  readonly features: readonly string[];
  readonly capabilities: readonly object[];
  /** Clockify requests the add-on made, without query strings. */
  readonly requests: readonly {
    readonly method: string;
    readonly path: string;
    readonly status: number;
    readonly action: string;
  }[];
  /** The add-on's requests that the emulator refused with 501 for want of a measured answer, one line each. */
  readonly refusals: readonly string[];
  readonly metrics: object;
  readonly blocked: readonly string[];
  readonly errors: readonly {
    readonly source: string;
    readonly message: string;
  }[];
}

/** The part of `outsideReceiver` in `@apet97/clockify-addon-sdk/testing` that a test with the host needs. */
export interface HostOutside {
  readonly origin: string;
  /** The calls so far, oldest first. */
  readonly calls: readonly {
    readonly method: string;
    readonly path: string;
    readonly headers: Headers;
    readonly body: string;
  }[];
  /** Answer the next calls with these, in this order: a response, an HTTP status, a status with `Retry-After`, or a fault. */
  answerNext(
    ...answers: readonly (
      | Response
      | number
      | { readonly status: number; readonly retryAfter: number | string }
      | "broken-body"
      | "drop"
      | "no-answer"
    )[]
  ): void;
}

export interface LocalHost {
  readonly origin: string;
  readonly manifest: object;
  readonly events: readonly object[];
  /** What the add-on reported. `message` is the text of the error and of its causes, without tokens. */
  readonly errors: readonly {
    readonly source: string;
    readonly message: string;
    readonly error: unknown;
  }[];
  /** Origins that the process tried to reach and the host refused. */
  readonly blocked: readonly string[];
  readonly identity: HostIdentity;
  readonly app: HostedInstance;
  /**
   * Stands in for the outside services that the add-on declares: what it sent them, and what they answer next.
   * Undefined for an add-on that declares no service and no variables.
   */
  readonly outside: HostOutside | undefined;
  /** The testkit emulator behind the simulated workspace. See @apet97/clockify115-testkit/addon. */
  readonly emulator: {
    readonly workspaceId: string;
    readonly addonId: string;
    readonly authToken: string;
    readonly requests: readonly object[];
    /** The twin's virtual time in epoch milliseconds, which a handler reads from `ctx.now()`. */
    now(): number;
    /** Let virtual time pass: the twin's clock, and with it the add-on's, moves forward. */
    advance(ms: number): Promise<void>;
  };
  install(): Promise<{ readonly status: number }>;
  setStatus(
    status: "ACTIVE" | "INACTIVE",
  ): Promise<{ readonly status: number }>;
  updateSettings(
    settings: readonly {
      readonly id: string;
      readonly name: string;
      readonly value: unknown;
    }[],
  ): Promise<{ readonly status: number }>;
  /** Wait until no job of the add-on runs. It gives false when one still does after 15 seconds. */
  settled(): Promise<boolean>;
  /** Uninstall and count, by table, the rows of any table that still hold the workspace's ID. A clean uninstall leaves none. */
  uninstall(): Promise<{
    readonly status: number;
    readonly residual: Record<string, number>;
  }>;
  url(
    path: string,
    options?: { readonly theme?: string; readonly language?: string },
  ): Promise<string>;
  page(
    path: string,
    options?: { readonly theme?: string },
  ): Promise<{ readonly status: number; readonly html: string }>;
  call(
    path: string,
    options?: { readonly method?: "GET" | "POST"; readonly body?: unknown },
  ): Promise<{ readonly status: number; readonly body: unknown }>;
  /**
   * Make the twin send a webhook event as Clockify would: change its state as the workspace user,
   * so it delivers a signed webhook to each subscribed path. See {@link HOST_TRIGGERS}.
   */
  trigger(event: string): Promise<HostWebhookRun>;
  webhook(
    event: string,
    payload: object,
    options?: { readonly path?: string; readonly idempotencyKey?: string },
  ): Promise<{ readonly status: number; readonly body: unknown }>;
  runSchedules(options?: { readonly now?: number }): Promise<unknown[]>;
  screenshot<T = undefined>(
    path: string,
    options?: {
      readonly file?: string;
      readonly width?: number;
      readonly height?: number;
      readonly theme?: string;
      readonly waitFor?: string;
      readonly act?: (page: HostPage) => Promise<T> | T;
    },
  ): Promise<HostScreenshot<T>>;
  state(): Promise<HostState>;
  /** Start a fresh workspace and add-on instance with other switches. */
  switch(
    changes: HostSwitches,
  ): Promise<Required<Pick<HostSwitches, "role" | "plan">> & HostSwitches>;
  close(): Promise<void>;
}

/** Run an add-on in a simulated Clockify backed by the testkit twin, headless, with fetch and Chrome kept on loopback: install, use, screenshot and uninstall. Add-on Studio uses the same engine. */
export function startLocalHost(options: LocalHostOptions): Promise<LocalHost>;
/** The engine shared by Add-on Studio and the local host: one emulated workspace and one add-on instance on one origin. */
export function openHostSession(options: object): Promise<object>;
/** Replace tokens and the given secrets in text. */
export function hideSecrets(
  text: string,
  secrets?: readonly (string | undefined)[],
): string;
export interface TunnelRequest {
  readonly at: string;
  readonly kind: "lifecycle" | "webhook" | "manifest" | "request";
  readonly method: string;
  /** The path without its query, which can carry a token. */
  readonly path: string;
  readonly event?: string;
  readonly status: number;
  /** For a signed call the add-on routes: true when the SDK verified it (2xx), false on 401 or 403. Absent otherwise, such as for a 404. */
  readonly verified?: boolean;
}

/**
 * Serve a spec project's add-on from this machine at a named Cloudflare Tunnel's stable hostname, in
 * developer mode, so it can be installed by link in a Clockify developer workspace and receive real
 * lifecycle calls and webhooks. Needs cloudflared logged in, the named tunnel and its DNS route.
 */
export function startAddonTunnel(options: {
  readonly hostname: string;
  /** Default: the hostname's first label. */
  readonly tunnel?: string;
  readonly directory?: string;
  /** The loopback port the tunnel serves. The add-on listens on the next one. Default: 8788. */
  readonly port?: number;
  readonly timeoutMs?: number;
  readonly onRequest?: (request: TunnelRequest) => void;
  readonly env?: Record<string, string | undefined>;
  /**
   * Start the add-on in this process, with the environment that its own process would get, and answer its requests.
   * An add-on for Cloudflare Workers needs it. Default: `src/index.ts` on Node.
   */
  readonly serveAddon?: (env: Record<string, string | undefined>) => Promise<{
    handle(request: Request): Promise<Response>;
    close(): Promise<unknown>;
  }>;
  /** Stops the add-on and the connector, also while they start: the call then rejects with the reason of the signal. */
  readonly signal?: AbortSignal;
}): Promise<{
  readonly key: string;
  readonly url: string;
  readonly manifestUrl: string;
  readonly tunnel: string;
  readonly stopped: Promise<{
    readonly child: "add-on" | "cloudflared";
    /** The exit code, or null for a process that a signal ended. */
    readonly code: number | null;
    /** The signal that ended the process, such as SIGKILL, or null. */
    readonly signal: string | null;
  }>;
  close(): Promise<void>;
}>;

export interface DeployResult {
  readonly directory: string;
  /** The Worker name from wrangler.toml, or from `config`. */
  readonly worker: string;
  /** The deployed public origin, kept as PUBLIC_BASE_URL in the same file. */
  readonly url: string;
  /** The D1 database name, when the project binds one. */
  readonly database?: string;
  /** The URL to paste into Clockify's install by URL. */
  readonly manifestUrl: string;
  /** The HTTP status of the deployed /manifest, when it answered 200. */
  readonly status?: number;
  readonly message: string;
  /** True when the deployed /manifest answered 200, validates and matches the key and URL. */
  readonly ok: boolean;
}

/**
 * Deploy a Workers spec project with wrangler to the Worker named in wrangler.toml, then check that its
 * /manifest answers 200 and validates. It refuses (E_DEPLOY) while a decision or a question of the spec is
 * open. Without `force` it runs npm run verify first and refuses when that fails. It creates the D1 database on
 * the first deploy, sets ADDON_KEY as a Worker secret when the Worker has none, and never prints a secret. It makes
 * no new ADDON_KEY for a database that has installations.
 */
export function deployAddon(options?: {
  readonly directory?: string;
  readonly force?: boolean;
  /**
   * The file of a test deployment beside wrangler.toml, such as wrangler.test.toml. It is refused when it has the Worker
   * name, a database or the address of wrangler.toml. Default: wrangler.toml.
   */
  readonly config?: string;
  /** Each progress line. */
  readonly log?: (line: string) => void;
}): Promise<DeployResult>;

/** The installed Chrome or Chromium, or undefined. */
export function findChrome(
  env?: Record<string, string | undefined>,
): string | undefined;

/** The webhook events the local host can make the twin send by changing its state. */
export const HOST_TRIGGERS: readonly string[];

export interface HostWebhookRun {
  readonly event: string;
  /** The manifest paths subscribed to the event. */
  readonly paths: readonly string[];
  /**
   * `delivered`: the twin sent the event and every delivery the change caused answered 2xx with no
   * add-on error. `failed`: a delivery answered otherwise or the add-on reported an error.
   * `not-triggered`: the change is not possible for this role and plan (see `reason`), so the handler did not run.
   * `not-covered`: the host has no change that sends the event. Test its handler with `webhook()`.
   */
  readonly status: "delivered" | "failed" | "not-triggered" | "not-covered";
  readonly reason?: string;
  /** Every signed delivery the change caused, with the add-on's HTTP status. */
  readonly deliveries: readonly {
    readonly event: string;
    readonly status: number;
    readonly delivery?: string;
  }[];
}

export interface LocalHostReport {
  /** True when `failures` is empty. */
  readonly ok: boolean;
  /**
   * One sentence for each thing that is wrong: an install, page or uninstall with another status than expected, a
   * page or handler that reached outside the host, a webhook event that failed or whose handler did not run
   * (`not-triggered`), an error that the add-on reported, and data left after the uninstall.
   */
  readonly failures: readonly string[];
  readonly switches: HostSwitches;
  readonly install: { readonly status: number };
  readonly pages: readonly {
    readonly path: string;
    readonly status: number;
    /** 403 for an admin-only page (or the settings page) when the role is neither owner nor admin, else 200. */
    readonly expected: 200 | 403;
    readonly file?: string;
    readonly outside?: readonly string[];
  }[];
  /** One run per declared webhook event, or per `triggers` entry. */
  readonly webhooks: readonly HostWebhookRun[];
  readonly clockifyRequests: number;
  /** The add-on's requests that the emulator refused with 501 for want of a measured answer, one line each. */
  readonly refusals: readonly string[];
  readonly errors: readonly {
    readonly source: string;
    readonly message: string;
  }[];
  readonly uninstall: {
    readonly status: number;
    readonly residual: Record<string, number>;
  };
  readonly blocked: readonly string[];
  /** `os-sandbox` when the run had no outbound network at the OS level, else `process`. */
  readonly isolation: "os-sandbox" | "process";
}

/** Run a spec project's add-on in the local host: install, open and screenshot each page, trigger each declared webhook, uninstall and check for leftovers. */
export function runLocalHost(
  options?: HostSwitches & {
    readonly directory?: string;
    readonly screenshots?: string;
    /** On macOS, deny all outbound network at the OS level with sandbox-exec. Throws elsewhere. */
    readonly offline?: boolean;
    /** Trigger only these declared webhook events. Default: every declared event. */
    readonly triggers?: readonly string[];
  },
): Promise<LocalHostReport>;

/** The request workflow's files, relative to the project directory. */
export const workflowFiles: Readonly<{
  request: "workflow/request.md";
  spec: "addon.spec.json";
  invariants: "workflow/invariants.ts";
  proposal: "workflow/PROPOSAL.md";
  approval: "workflow/approval.json";
  /**
   * Written by a passing verify: the approval digest and a digest of package.json, src/ and tests/.
   * A passing audit of that code adds an `audit` entry, which the preview requires.
   */
  verified: "workflow/verified.json";
}>;

export type WorkflowStep =
  | "request"
  | "proposal"
  | "approval"
  | "generate"
  | "install"
  | "complete"
  | "verify"
  | "audit"
  | "preview";

/** The steps in the order runWorkflow takes them. */
export const workflowSteps: readonly WorkflowStep[];

/** Write workflow/request.md, a starter addon.spec.json and a starter workflow/invariants.ts in a new or empty directory. */
export function startAddonRequest(options: {
  readonly directory: string;
  readonly request: string;
  readonly key?: string;
  readonly name?: string;
}): Promise<{
  readonly directory: string;
  readonly files: readonly string[];
  /** The shapes to choose from. Take the one that fits the request, or none. */
  readonly shapes: readonly ShapeRow[];
}>;

/** One Clockify operation in the plan of API effects, with the behaviour model's claims and their evidence labels. */
export interface WorkflowEffect {
  readonly operation: string;
  readonly request: string;
  readonly effect: string;
  readonly write: boolean;
  readonly evidence: string;
  readonly scope: string;
  readonly scopeEvidence: string;
  readonly repeat: string;
  readonly repeatEvidence: string;
  /** The request names no record: Clockify changes whichever one is current, so a repeat can change another one. */
  readonly unnamed: boolean;
  readonly callers: readonly string[];
}

/**
 * Write workflow/PROPOSAL.md from the request, the spec and the invariants. It refuses with
 * E_WORKFLOW_FINDINGS, and writes no proposal, when a later step would refuse the spec or the
 * invariants. The reason lists each finding with its advice. It loads workflow/invariants.ts in a
 * process of its own, without running a step, and runs the migrations on an empty database.
 */
export function proposeAddon(options?: {
  readonly directory?: string;
}): Promise<{
  readonly directory: string;
  readonly proposal: string;
  /** The digest that an approval binds: request, spec, invariants and proposal. */
  readonly digest: string;
  /**
   * The earlier approval. `current` is true when it covers this proposal. Otherwise `changes` holds the lines of
   * "Changes since the approval" in the proposal.
   */
  readonly approval?: {
    readonly approvedBy: string;
    readonly approvedAt: string;
    readonly current: boolean;
    readonly changes?: readonly string[];
  };
  readonly effects: readonly WorkflowEffect[];
  /** The questions that the spec and the request raise, with the recorded answers. An open one blocks the approval. */
  readonly decisions: readonly DecisionReport[];
  /** The questions that only lack a word in the request. They block nothing. */
  readonly notAsked: readonly {
    readonly id: string;
    readonly question: string;
  }[];
  /**
   * The recorded answers that no rule and no step of the invariants tries, each with the record that a test of it
   * needs. An add-on that does something else passes the invariants. They block nothing.
   */
  readonly untested: readonly {
    readonly id: string;
    readonly choice: string;
    readonly needs: string;
  }[];
  readonly invariants: readonly string[];
}>;

/**
 * Record a person's approval of the current proposal in workflow/approval.json. It refuses with
 * E_WORKFLOW_UNDECIDED while a question has no entry in `decisions`; the reason
 * lists each open question, its options and the spec edit that answers it. It refuses with
 * E_WORKFLOW_FINDINGS what proposeAddon refuses, since the files can change after it. It shows the
 * proposal digest and the questions that were not asked, asks for a one-time code at an interactive terminal, and refuses with
 * E_WORKFLOW_APPROVAL without a TTY or when an agent or CI variable (such as CLAUDECODE,
 * CODEX_SANDBOX or CI) is set. `unattended: true` skips the confirmation and records
 * `mode: "unattended"`, which the audit reports as a warning and the preview as a blocker.
 */
export function approveAddon(options: {
  readonly directory?: string;
  readonly by: string;
  readonly unattended?: boolean;
}): Promise<{
  readonly directory: string;
  readonly approvedBy: string;
  readonly approvedAt: string;
  /** attended: confirmed at a terminal. A record without the field counts as unattended. */
  readonly mode: "attended" | "unattended";
  readonly digest: string;
  readonly files: Readonly<Record<string, string>>;
}>;

/** Generate the approved project and tests/invariants.test.ts. Refuses with E_WORKFLOW_UNAPPROVED without a current approval. */
export function generateApprovedAddon(options?: {
  readonly directory?: string;
}): Promise<GenerateReport & { readonly stubs: readonly string[] }>;

/**
 * Check that package.json keeps the generated verify scripts, run npm run verify, run the approved
 * workflow/invariants.ts from a runner the workflow writes itself (not tests/invariants.test.ts),
 * and run the local host.
 */
export function verifyAddon(options?: {
  readonly directory?: string;
  /** Deny outbound network at the OS level for the host. Default: true on macOS. */
  readonly offline?: boolean;
}): Promise<{
  readonly directory: string;
  readonly ok: boolean;
  readonly checks: readonly {
    readonly id:
      | "scripts"
      | "verify"
      | "planted"
      | "invariants"
      | "host"
      | "twin"
      | "code";
    readonly ok: boolean;
    readonly message: string;
    readonly report?: LocalHostReport;
  }[];
}>;

/**
 * The readiness audit of an approved project, plus an `approval` check that warns when the
 * approval was recorded unattended. A passing audit of verified code is recorded for the preview.
 */
export function auditAddon(options?: {
  readonly directory?: string;
  readonly signal?: AbortSignal;
}): Promise<ReadinessReport>;

export interface PreviewResult {
  readonly directory: string;
  readonly folder: string;
  readonly key: string;
  readonly runtime: ClockifyAddonRuntime;
  readonly store: string;
  /** The approval digest the bundle was built from. */
  readonly approval: string;
  readonly approvedBy: string;
  /** unattended is also a blocker: a person must approve at a terminal before a deploy. */
  readonly approvalMode: "attended" | "unattended";
  readonly bundle: { readonly file: string; readonly sha256: string };
  readonly files: readonly string[];
  /** The exact deploy commands. The workflow never runs them. */
  readonly deploy: readonly string[];
  /** What must change before a real deploy, such as a missing wrangler.test.toml or an unattended approval. */
  readonly blockers: readonly string[];
  readonly dryRun?: {
    readonly ok: boolean;
    readonly message: string;
    readonly skipped?: boolean;
  };
  /** False until verify and the audit have passed for the approved files and the current code, or when the dry run fails. */
  readonly ok: boolean;
}

/** Build the deployable preview bundle in dist/preview. With dryRun, start it offline and compare its manifest. */
export function buildPreview(options?: {
  readonly directory?: string;
  readonly dryRun?: boolean;
}): Promise<PreviewResult>;

export interface WorkflowRun {
  readonly directory: string;
  readonly ok: boolean;
  readonly stoppedAt?: WorkflowStep;
  /** The command or action that continues the workflow. */
  readonly next?: string;
  readonly steps: readonly {
    readonly step: WorkflowStep;
    readonly status: "done" | "stopped";
    readonly message: string;
    readonly next?: string;
    readonly digest?: string;
    /** On the approval step. */
    readonly mode?: "attended" | "unattended";
    readonly deploy?: readonly string[];
  }[];
}

/** Run the steps in order and stop at the first that is not done. It never approves or deploys. */
export function runWorkflow(options?: {
  readonly directory?: string;
  readonly offline?: boolean;
}): Promise<WorkflowRun>;
