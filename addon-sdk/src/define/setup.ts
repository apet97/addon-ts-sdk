import { classifyClockifyFailure } from "../clockify115/failures";

/**
 * What the store holds for an installation whose set-up has not finished: how many runs have failed, and the time before
 * which no process starts the next one. A run that succeeds removes it, and so does an uninstall.
 */
export type UnfinishedSetup = { readonly tries: number; readonly nextAt: number };

/** Where the store holds the `UnfinishedSetup` of an installation. The key is the name of the job. */
export const SETUP_COLLECTION = "clockify:setup";

/** A set-up that may start at once. */
export const NEW_SETUP: UnfinishedSetup = { tries: 0, nextAt: 0 };

const MINUTE_MS = 60_000;
/** The first pause is the time between two checks of the schedules. */
const FIRST_PAUSE_MS = 5 * MINUTE_MS;
const LONGEST_PAUSE_MS = 24 * 60 * MINUTE_MS;

/**
 * Whether Clockify refused a call until a person changes something: the manifest lacks a scope, the plan lacks a feature,
 * or Clockify does not open the operation to add-ons.
 */
async function needsAPerson(error: unknown) {
  // It throws an error that did not come from Clockify.
  const failure = await classifyClockifyFailure(error).catch(() => undefined);
  if (failure?.kind === "forbidden") return failure.reason !== undefined;
  return failure?.kind === "restricted";
}

/** Put off the next try after a failed run. The pauses double from 5 minutes to a day. */
export async function afterFailure(
  { tries }: UnfinishedSetup,
  error: unknown,
  now: number,
): Promise<UnfinishedSetup> {
  const pause = (await needsAPerson(error))
    ? LONGEST_PAUSE_MS
    : Math.min(FIRST_PAUSE_MS * 2 ** tries, LONGEST_PAUSE_MS);
  // A run fails some time after the check that started it. A minute less, and the check at the end of the pause is not
  // too early for the next try.
  return { tries: tries + 1, nextAt: now + pause - MINUTE_MS };
}
