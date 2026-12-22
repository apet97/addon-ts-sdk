import { EVERYDAY_RECORDS, EVERYDAY_STEPS } from "./everyday";
import { EVERYDAY_FAULTS } from "./everyday-faults";
import { FIRST_REFUSED, SERVICE_FAULTS } from "./messages";
import type { CheckInvariantsOptions } from "./invariants";

/** A misspelled option changes nothing and says nothing, so the harness refuses each name it does not know. */
export function knownOptions(
  what: string,
  given: object | undefined,
  known: readonly string[],
  /** Options that the caller takes apart before this check, for the message. */
  more: readonly string[] = [],
): void {
  for (const name of Object.keys(given ?? {}))
    if (!known.includes(name))
      throw new TypeError(
        `${what} has no option ${JSON.stringify(name)}. Use ${[...known, ...more].join(", ")}.`,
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
  "ownKeyPair",
] as const;

/** The runtime options that a test may give the add-on. The harness sets the public key, the origin, `fetch` and `db`. */
export const ENV_OPTIONS = [
  "codec",
  "now",
  "store",
  "stores",
  "publicOrigin",
  "baseUrl",
  "operations",
  "maxBodyBytes",
  "developer",
  "developerWorkspaceId",
  "localEmulatorOrigin",
  "parser",
  "expectedWorkspaceId",
  "expectedAddonId",
  "decodeWebhookPayload",
  "jobOptions",
  "webhookLeaseMs",
  "onError",
  "trustIncomingRequestId",
  "requestBudget",
  "observe",
  "verifySession",
  "variables",
  "resolveHost",
] as const;

export const SUITE_OPTIONS = [
  "addon",
  "invariants",
  "settled",
  "removed",
  "steps",
  "showsIds",
  "defaults",
  "untriedWrites",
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
  "setting",
  "database",
] as const;
/** The parts of a run's world. A misspelled part would leave it to the seed. */
export const SETTING_PARTS = [
  "timeZone",
  "now",
  "role",
  "plan",
  "currency",
  "weekStart",
  "workspaceWeekStart",
  "processTimeZone",
] as const;

/** Refuse a misspelled option of the suite, of a rule or of a step before the first run. */
export function checkSuite(options: CheckInvariantsOptions) {
  knownOptions("checkInvariants", options, SUITE_OPTIONS);
  knownOptions("setting", options.setting, SETTING_PARTS);
  knownOptions("env", options.env, ENV_OPTIONS);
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
      "delivered",
      "check",
    ]);
  const records: readonly string[] = EVERYDAY_RECORDS;
  const defaults = [
    ...records,
    ...[...EVERYDAY_STEPS, ...EVERYDAY_FAULTS, ...SERVICE_FAULTS, FIRST_REFUSED].map(
      ({ name }): string => name,
    ),
  ];
  knownOptions("defaults", options.defaults, defaults);
  for (const [write, reason] of Object.entries(options.untriedWrites ?? {}))
    if (!reason.trim())
      throw new TypeError(`untriedWrites: ${JSON.stringify(write)} needs a reason in words.`);
  for (const [name, choice] of Object.entries(options.defaults ?? {})) {
    knownOptions(`The default ${JSON.stringify(name)}`, choice, ["weight", "leaveOut"]);
    if (records.includes(name) && !("leaveOut" in choice))
      throw new TypeError(`${name} has no weight: it can only be left out, with a reason.`);
    if ("leaveOut" in choice === "weight" in choice)
      throw new TypeError(
        `Give the default ${JSON.stringify(name)} a weight or a leaveOut reason.`,
      );
    if (
      "leaveOut" in choice
        ? !choice.leaveOut.trim()
        : !(Number.isSafeInteger(choice.weight) && choice.weight > 0)
    )
      throw new TypeError(
        `The default ${JSON.stringify(name)} needs a whole weight from 1, or a leaveOut reason in words.`,
      );
  }
  for (const step of options.steps)
    knownOptions(`The step ${JSON.stringify(step.name)}`, step, ["name", "weight", "run"]);
}
