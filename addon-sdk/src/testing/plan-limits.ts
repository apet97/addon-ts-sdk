import type { CapabilityEntity, CapabilityPlan } from "@apet97/clockify115-sdk/capabilities";
import { once } from "../shared/once";
import { operationAt, pathOf } from "./operations";
import { TOKEN } from "./refusals";

const loadPlans = /* @__PURE__ */ once(async () => {
  const [{ canPerform }, guard] = await Promise.all([
    import("@apet97/clockify115-sdk/capabilities"),
    import("@apet97/clockify115-sdk"),
  ]);
  return { canPerform, ...guard };
});

/** What a request can hold that needs a higher plan than the operation itself, in words. */
export const planFacts: readonly (readonly [string, CapabilityEntity])[] = [
  ["`billable: true`", { billable: true }],
  ["a change of `billable`", { changesBillable: true }],
  ["`hourlyRate`", { hourlyRate: true }],
  ["`costRate`", { costRate: true }],
  ["`isPublic: false`", { visibility: "private" }],
  ["`isPublic: false`", { requestedVisibility: "private" }],
  ['`type: "BREAK"`', { entryType: "BREAK" }],
  ["the record of another user", { subject: "other" }],
  ["custom fields", { customFieldSupplied: true }],
  ["custom fields of users", { fieldTarget: "USER" }],
  ["custom fields of time entries", { fieldTarget: "TIMEENTRY" }],
  ["user groups", { userGroups: true }],
  ["project members", { projectAccess: true }],
  ["rates of tasks", { taskRate: true }],
  ["a time estimate", { timeEstimate: true }],
  ["a budget", { budget: true }],
  ["a client currency", { clientCurrency: true }],
  ["earned amounts", { measure: "EARNED" }],
  ["cost amounts", { measure: "COST" }],
  ["profit", { measure: "PROFIT" }],
  ["an approval filter", { filterByApproval: true }],
  ["an invoice filter", { filterByInvoice: true }],
  ["rounding", { rounding: true }],
  ["a time audit", { timeAudit: true }],
  ["more than 31 days", { over31Days: true }],
  ["a CSV export", { exportType: "CSV" }],
  ["an XLSX export", { exportType: "XLSX" }],
  ["expenses", { importExpenses: true }],
  ["expense approvals", { approvalType: "EXPENSE" }],
  ["combined approvals", { approvalType: "TIMESHEET_AND_EXPENSE" }],
  ["the project manager role", { assignedRole: "PROJECT_MANAGER" }],
  ["the team manager role", { assignedRole: "TEAM_MANAGER" }],
  ...(
    [
      "INVOICE_TIME",
      "INVOICE_AMOUNT_LIST",
      "INVOICE_DETAILED",
      "BALANCE_LIST",
      "TIMEOFF_DETAILED",
      "TIMEOFF_HOLIDAY",
      "TIMEOFF_BALANCE",
      "APPROVAL_DETAILED",
      "APPROVAL_SUMMARY",
      "ATTENDANCE_DETAILED",
      "ATTENDANCE_SUMMARY",
      "EXPENSE_DETAILED",
      "EXPENSE_SUMMARY",
      "ASSIGNMENT_LIST",
      "ASSIGNMENT_SCHEDULE",
    ] as const
  ).map((reportType) => [`the report type \`${reportType}\``, { reportType }] as const),
];

/** A part of an operation that Clockify refuses on the lower plans. */
export interface PlanLimit {
  readonly operation: string;
  /** The lowest plan on which Clockify accepts it. */
  readonly requiredPlan: string;
  /** What a request holds that needs this plan, in words. */
  readonly needs: readonly string[];
}

type CanPerform = typeof import("@apet97/clockify115-sdk/capabilities").canPerform;

/** One fact of a request that needs a higher plan than its operation. */
interface HigherFact {
  readonly operation: string;
  readonly requiredPlan: string;
  readonly words: string;
  /** The names that the SDK gives to what the plan lacks. */
  readonly features: readonly string[];
}

function higherFacts(
  canPerform: CanPerform,
  operations: readonly string[],
  plan: string,
): HigherFact[] {
  const missing = (operation: string, entity?: CapabilityEntity) => {
    const found = canPerform(operation as Parameters<CanPerform>[0], {
      plan: plan as CapabilityPlan,
      tokenType: "addonToken",
      ...(entity && { entity }),
    });
    return found.reason === "plan_feature_unavailable" ? found : undefined;
  };
  return operations
    .filter((operation) => !missing(operation))
    .flatMap((operation) =>
      planFacts.flatMap(([words, entity]) => {
        const found = missing(operation, entity);
        return found?.requiredPlan
          ? [
              {
                operation,
                requiredPlan: found.requiredPlan,
                words,
                features: found.requiredFeatures,
              },
            ]
          : [];
      }),
    );
}

/** One limit for each operation and plan. */
function grouped(facts: readonly HigherFact[]): PlanLimit[] {
  const limits = new Map<string, PlanLimit & { readonly needs: string[] }>();
  for (const { operation, requiredPlan, words } of facts) {
    const key = `${operation} ${requiredPlan}`;
    const limit = limits.get(key) ?? { operation, requiredPlan, needs: [] };
    if (!limit.needs.includes(words)) limit.needs.push(words);
    limits.set(key, limit);
  }
  return [...limits.values()];
}

/**
 * The parts of these operations that a workspace on `plan` does not have, although it has the operation. `canPerform`
 * is the function of `@apet97/clockify115-sdk/capabilities`, which knows the plan of each feature.
 */
export const planLimits = (
  canPerform: CanPerform,
  operations: readonly string[],
  plan: string,
): PlanLimit[] => grouped(higherFacts(canPerform, operations, plan));

/** The stored record that an update replaces: the table and the path parameter that names it. */
const stored: Readonly<Record<string, readonly [string, string]>> = {
  "projects.update": ["projects", "projectId"],
  "tasks.update": ["tasks", "taskId"],
  "timeEntries.update": ["entries", "timeEntryId"],
  "clients.update": ["clients", "clientId"],
};

type Row = Readonly<Record<string, unknown>>;

/** The person whom the add-on's token stands for. */
function personOf(token: string): unknown {
  try {
    return (JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString()) as Row).user;
  } catch {
    return undefined;
  }
}

function jsonOf(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Which plan limits of an add-on the runs reached. */
export interface PlanWatch {
  /** Look at a request of the add-on and at the answer. `request` still has its body. */
  see(
    request: Request,
    response: Response,
    world: { readonly plan: string; readonly state: Readonly<Record<string, unknown>> },
  ): Promise<void>;
  /** The limits for which no run had a request of the add-on that Clockify refused. */
  unreached(): PlanLimit[];
}

/** Watch the plan limits of these operations. `lowest` is the lowest plan that the add-on supports. */
export async function watchPlans(
  operations: readonly string[],
  lowest: string,
): Promise<PlanWatch | undefined> {
  const { canPerform, checkPlan, normalizePlan, PlanUnavailableError } = await loadPlans();
  type Input = Parameters<typeof checkPlan>;
  /** What the SDK's plan table says about this request, before Clockify answers it. */
  const refusalOf = (
    operation: string,
    supplied: string,
    ...rest: [Input[2], Input[3], Input[4]]
  ) => {
    const plan = normalizePlan(supplied);
    if (!plan) return undefined;
    try {
      checkPlan(operation as Input[0], { supplied, plan, features: null, settings: {} }, ...rest);
    } catch (error) {
      if (error instanceof PlanUnavailableError) return error;
      throw error;
    }
    return undefined;
  };
  const facts = higherFacts(canPerform, operations, lowest);
  if (!facts.length) return undefined;
  const reached = new Set<HigherFact>();
  return {
    async see(request, { status }, { plan, state }) {
      if (status < 400 || status >= 500 || status === 429) return;
      const { pathname, searchParams } = new URL(request.url);
      const operation = await operationAt(request.method, pathname);
      const open = facts.filter((fact) => fact.operation === operation?.name && !reached.has(fact));
      if (!operation || !open.length) return;
      const path: Readonly<Partial<Record<string, string>>> =
        pathOf(operation).exec(pathname)?.groups ?? {};
      const [table, key] = stored[operation.name] ?? [];
      const current =
        table && key
          ? (state[table] as readonly Row[]).find(({ id }) => id === path[key])
          : undefined;
      const owner = path.userId ?? current?.userId;
      const self = personOf(request.headers.get(TOKEN) ?? "");
      const refusal = refusalOf(
        operation.name,
        plan,
        { path, query: Object.fromEntries(searchParams), body: jsonOf(await request.text()) },
        operation.name.startsWith("timeEntries.") && owner
          ? { subject: owner === self ? "self" : "other" }
          : {},
        current,
      );
      // Another refusal, such as that of a role, says nothing about the plan.
      if (!refusal || (refusal.answer && refusal.answer.status !== status)) return;
      for (const fact of open)
        if (fact.features.some((feature) => refusal.features.includes(feature))) reached.add(fact);
    },
    unreached: () => grouped(facts.filter((fact) => !reached.has(fact))),
  };
}
