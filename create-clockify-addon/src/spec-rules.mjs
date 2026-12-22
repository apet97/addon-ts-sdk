import { join } from "node:path";
import { createRequire } from "node:module";

/**
 * The rules of the readiness audit that read only the spec and its manifest. `--workflow propose` checks them
 * before a person approves, and `--ready` checks them again, so both say the same.
 */

/** The manifest key that a project made without --key has until the developer sets the key from the Developer Portal. */
export const placeholderKey = "replace-with-your-unique-addon-key";

/** The operations listed in each uses array of a spec. */
export function uses(value) {
  if (Array.isArray(value)) return value.flatMap(uses);
  if (value === null || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, item]) =>
    key === "uses" && Array.isArray(item) ? item : uses(item),
  );
}

/**
 * Each fact of a request that can need a higher plan than its operation: what the author writes, and the entity
 * fact that the SDK's plan table reads. The table says which operation needs which plan for it.
 */
export const planFacts = Object.freeze([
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
  ...[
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
  ].map((reportType) => [`the report type \`${reportType}\``, { reportType }]),
]);

/** The SDK's plan table, from the project or beside the creator, or undefined before npm install. */
function capabilities(directory) {
  for (const base of [join(directory, "package.json"), import.meta.url]) {
    try {
      return createRequire(base)("@apet97/clockify115-sdk/capabilities");
    } catch (error) {
      if (error.code !== "MODULE_NOT_FOUND") throw error;
    }
  }
}

/** The plan that an operation needs with these facts, when `plan` does not include it. */
function missingPlan(sdk, operation, plan, entity) {
  const found = sdk.canPerform(operation, {
    plan,
    tokenType: "addonToken",
    ...(entity && { entity }),
  });
  return found.reason === "plan_feature_unavailable" ? found : undefined;
}

/** The handlers that call Clockify with the installation token. It acts for the whole workspace, not for one person. */
const workspaceHandler = /^(?:webhooks|jobs|lifecycle|links)\./;

/** The handlers of a spec that have the operation in `uses`, such as `components.goals.actions.save`. */
function callersOf(value, operation, path = []) {
  if (value === null || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, item]) => {
    if (key !== "uses") return callersOf(item, operation, [...path, key]);
    return item.includes(operation) ? [path.join(".")] : [];
  });
}

/**
 * Whether each operation of the spec exists on a plan: the chosen one, or the lowest plan of the manifest. An operation
 * can need a higher plan only for another person's record. A handler with the installation token reaches such records.
 * Whether a page or an action does, the spec does not say.
 */
export function planRule(directory, manifest, spec, chosen) {
  const sdk = capabilities(directory);
  if (!sdk)
    return {
      id: "plan",
      status: "skip",
      message: "Run npm install to check plan requirements.",
    };
  const target = chosen ?? manifest.minimalSubscriptionPlan;
  const list = new Intl.ListFormat("en-GB", { type: "conjunction" });
  const gaps = [];
  const doubts = [];
  const needs = (operation, { requiredPlan, requiredFeatures }) =>
    `${operation} needs ${requiredPlan} (${requiredFeatures.join(", ")})`;
  for (const operation of new Set(uses(spec))) {
    const always = missingPlan(sdk, operation, target);
    if (always) {
      gaps.push(needs(operation, always));
      continue;
    }
    const others = missingPlan(sdk, operation, target, { subject: "other" });
    if (!others) continue;
    const need = `${needs(operation, others)} for the record of another user`;
    const callers = callersOf(spec, operation);
    const wide = callers.filter((id) => workspaceHandler.test(id));
    if (wide.length)
      gaps.push(
        `${need}, and ${list.format(wide)} ${wide.length > 1 ? "act" : "acts"} for the whole workspace`,
      );
    else
      doubts.push(
        `${need}. If ${list.format(callers)} can change one, raise minimalSubscriptionPlan in addon.spec.json.`,
      );
  }
  if (gaps.length)
    return {
      id: "plan",
      status: "fail",
      message: `${
        chosen
          ? `These operations are unavailable on the ${target} plan:`
          : "Raise minimalSubscriptionPlan in addon.spec.json or remove the operation:"
      } ${gaps.join("; ")}.`,
    };
  if (doubts.length)
    return { id: "plan", status: "warn", message: doubts.join(" ") };
  return {
    id: "plan",
    status: "pass",
    message: `Every operation is available on the ${target} plan.`,
  };
}

/** Per operation that the lowest plan includes: the requests of it that need a higher plan, by that plan. */
export function planLimits(directory, manifest, operations) {
  const sdk = capabilities(directory);
  const plan = manifest.minimalSubscriptionPlan;
  if (!sdk) return [];
  return operations.flatMap((operation) => {
    if (missingPlan(sdk, operation, plan)) return [];
    const needs = new Map();
    for (const [label, entity] of planFacts) {
      const higher = missingPlan(sdk, operation, plan, entity)?.requiredPlan;
      if (higher)
        needs.set(higher, [...new Set([...(needs.get(higher) ?? []), label])]);
    }
    return needs.size ? [{ operation, needs: Object.fromEntries(needs) }] : [];
  });
}

export function storageRule(store) {
  return store === "memory"
    ? {
        id: "storage",
        status: "fail",
        message:
          "Memory storage loses installations on restart. Choose sqlite, postgres or d1 in addon.spec.json.",
      }
    : {
        id: "storage",
        status: "pass",
        message: `Installations persist in ${store}.`,
      };
}

/** `next` is what a project that exists does after the key is set. */
export function keyRule(key, next = "") {
  return key === placeholderKey
    ? {
        id: "key",
        status: "fail",
        message: `The manifest key is the placeholder ${placeholderKey}. Set key in addon.spec.json to the key of the add-on in the Developer Portal${next}.`,
      }
    : { id: "key", status: "pass", message: `The manifest key is ${key}.` };
}

/** What the Marketplace listing needs from the manifest. A missing part is a warning. */
export function listingRule(manifest) {
  const missing = ["description", "iconPath"].filter(
    (field) => !manifest[field],
  );
  return missing.length
    ? {
        id: "listing",
        status: "warn",
        message: `Add to addon.spec.json: ${missing.join(", ")}.`,
      }
    : {
        id: "listing",
        status: "pass",
        message: "The manifest has a description and an icon.",
      };
}
