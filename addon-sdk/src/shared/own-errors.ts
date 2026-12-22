import type { AddonErrorReporter } from "./addon";

const ownErrors = Symbol.for("@apet97/clockify-addon-sdk/own-errors");

/** Mark the reporter of a test: it gets each error itself. The one of an add-on that runs gets a redacted copy. */
export function withOwnErrors(report: AddonErrorReporter): AddonErrorReporter {
  return Object.assign(report, { [ownErrors]: true });
}

export const takesOwnErrors = (report: AddonErrorReporter): boolean => ownErrors in report;
