import { redactClockifyError } from "../clockify/clockify-observability";
import type { AddonErrorContext, AddonErrorReporter } from "../shared/addon";
import { withOwnErrors } from "../shared/own-errors";

const jwt = /eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}/g;

/** The text of an error, without tokens. */
export const text = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).replace(jwt, "[token]");

/**
 * Why the add-on failed, for the author of a test: the text of an error and of each of its causes. A log hides a text
 * that has a word such as "key", because a secret can stand beside it. The author needs it, so only tokens are hidden
 * here. A failed Clockify request names its route, as in a log.
 */
export function reportedText(error: unknown): string {
  const texts: string[] = [];
  let own = error;
  for (let copy: unknown = redactClockifyError(error); copy instanceof Error; copy = copy.cause) {
    texts.push(copy.message === "[redacted]" ? text(own) : copy.message);
    own = (own as Error).cause;
  }
  return texts.join(" Caused by: ");
}

/** The reporter of a local host: it gets the redacted error of a log, and the text that tells its author why. */
export const withErrorText = (
  report: (error: unknown, context: AddonErrorContext, text: string) => void,
): AddonErrorReporter =>
  withOwnErrors((error, context) =>
    report(redactClockifyError(error), context, reportedText(error)),
  );
