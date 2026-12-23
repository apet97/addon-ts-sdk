import { operationsOf } from "./compile.mjs";
import { load } from "./project-tools.mjs";

/**
 * The rules of the readiness audit that read only the spec and its manifest. `--workflow propose` checks them
 * before a person approves, and `--ready` checks them again, so both say the same.
 */

/** The manifest key that a project made without --key has until the developer sets the key from the Developer Portal. */
export const placeholderKey = "replace-with-your-unique-addon-key";

/** The SDK's plan table, from the project or beside the creator, or undefined before npm install. */
const capabilities = (directory) =>
  load("@apet97/clockify115-sdk/capabilities", directory);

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
const workspaceHandler = /^(?:webhooks|jobs|lifecycle|links|projections)\./;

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
  for (const operation of operationsOf(spec, directory)) {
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
