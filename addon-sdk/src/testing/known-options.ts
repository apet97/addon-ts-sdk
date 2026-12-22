import type { CheckInvariantsOptions } from "./invariants";

/** A misspelled option changes nothing and says nothing, so the harness refuses each name it does not know. */
export function knownOptions(
  what: string,
  given: object | undefined,
  known: readonly string[],
): void {
  for (const name of Object.keys(given ?? {}))
    if (!known.includes(name))
      throw new TypeError(
        `${what} has no option ${JSON.stringify(name)}. Use ${known.join(", ")}.`,
      );
}

/** The options of the testkit's `emulateAddon` that a test may set. The harness sets the manifest and the handler. */
export const EMULATOR_OPTIONS = [
  "role",
  "plan",
  "settings",
  "recordedSettings",
  "scope",
  "now",
  "timeZone",
  "currency",
  "seed",
  "scenarios",
  "lockSchedule",
  "customFieldType",
  "faults",
  "visibilityDelayMs",
  "readAfterWrite",
  "totalVisibility",
  "rateLimit",
  "planGates",
  "decisions",
  "onWebhook",
  "webhookRetryMs",
  "workspaceId",
  "userId",
  "entryReceipt",
  "addonId",
  "addonUrl",
  "dispatchTimeoutMs",
  "region",
  "developer",
  "serviceOrigin",
  "issuer",
  "tokenTtlSeconds",
] as const;

/** Refuse a misspelled option of the suite, of a rule or of a step before the first run. */
export function checkSuite(options: CheckInvariantsOptions) {
  knownOptions("checkInvariants", options, [
    "addon",
    "invariants",
    "settled",
    "removed",
    "steps",
    "setup",
    "transport",
    "settle",
    "faults",
    "faultRate",
    "runs",
    "length",
    "seed",
    "upgrade",
    "cleanup",
    "env",
    "emulator",
    "database",
  ]);
  knownOptions("upgrade", options.upgrade, ["from", "before", "invariants"]);
  for (const rule of [
    ...options.invariants,
    ...(options.settled ?? []),
    ...(options.removed ?? []),
    ...(options.upgrade?.invariants ?? []),
  ])
    knownOptions(`The invariant ${JSON.stringify(rule.name)}`, rule, [
      "name",
      "description",
      "immediate",
      "check",
    ]);
  for (const step of options.steps)
    knownOptions(`The step ${JSON.stringify(step.name)}`, step, ["name", "weight", "run"]);
}
