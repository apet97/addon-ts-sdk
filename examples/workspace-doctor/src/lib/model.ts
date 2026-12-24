import {
  behavior,
  policy,
  type OperationName,
} from "@apet97/clockify115-sdk/behavior";
import type { MinorUnits } from "@apet97/clockify115-sdk/domain";

/** What the person reports. `any` checks every cause the doctor knows. */
export type Symptom =
  "wrong-amounts" | "missing-entries" | "rounding" | "time-zone" | "any";

/** The causes the doctor can name, each from records it read. */
export type Cause =
  | "rate-change"
  | "no-rate"
  | "not-billable"
  | "rounding"
  | "dst-shift"
  | "time-zone-day"
  | "deactivated-member"
  | "running-entry"
  | "no-entries";

/** The causes that can explain each symptom, most likely first. */
export const CAUSES: Readonly<
  Record<Exclude<Symptom, "any">, readonly Cause[]>
> = {
  "wrong-amounts": [
    "rate-change",
    "no-rate",
    "not-billable",
    "rounding",
    "dst-shift",
  ],
  "missing-entries": [
    "deactivated-member",
    "time-zone-day",
    "running-entry",
    "no-entries",
  ],
  rounding: ["rounding"],
  "time-zone": ["dst-shift", "time-zone-day"],
};

/** The longest period one diagnosis reads, from the behaviour model's audit window. */
export const MAX_DAYS: number = policy.dates.auditWindow;

/** Money always carries its currency. An amount Clockify did not give stays undefined, never zero. */
export interface Money {
  readonly amount: MinorUnits;
  readonly currency: string;
}

export interface Member {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  /** The IANA zone of the member's profile, or undefined when the profile does not say. */
  readonly timeZone: string | undefined;
  /** The read that returned the record. */
  readonly source: string;
}

export interface Entry {
  readonly id: string;
  readonly description: string;
  readonly start: string;
  /** Undefined while the timer runs. */
  readonly end: string | undefined;
  readonly billable: boolean;
  readonly projectId: string | undefined;
  readonly taskId: string | undefined;
  /** The rate stored on the entry, or null when the entry has none. */
  readonly hourlyRate: Money | null;
  readonly source: string;
}

export interface Project {
  readonly id: string;
  readonly name: string;
  /** The project's rate now, or null when the project sets none. */
  readonly hourlyRate: Money | null;
  /** The member's own rate on the project now, by user ID. */
  readonly memberRates: Readonly<Partial<Record<string, Money>>>;
  readonly source: string;
}

export interface RoundRule {
  readonly mode: "nearest" | "up" | "down";
  readonly minutes: number;
}

/** One request the doctor sent, without credentials or query strings. */
export interface Read {
  readonly id: string;
  readonly operation: OperationName;
  readonly about: string;
  readonly records: number;
}

/** Everything one diagnosis read. A diagnosis only cites what is in here. */
export interface Snapshot {
  readonly workspaceId: string;
  readonly settings: {
    readonly round: RoundRule | undefined;
    readonly roundText: string | undefined;
    readonly timeRoundingInReports: boolean | undefined;
    /** Whether a task can have a rate of its own, which goes before the rates of the member and the project. */
    readonly taskRates: boolean;
    readonly source: string;
  };
  readonly viewer: Member | undefined;
  readonly subject: Member;
  /** Whether the subject's workspace membership is deactivated; undefined when Clockify did not say. */
  readonly deactivated: boolean | undefined;
  /** The read that showed the membership status. */
  readonly membershipSource: string | undefined;
  readonly window: {
    readonly from: string;
    readonly to: string;
    readonly timeZone: string;
    readonly start: string;
    readonly end: string;
  };
  readonly entries: readonly Entry[];
  readonly projects: readonly Project[];
  /**
   * The rate Clockify applies when a project sets none: the subject's own workspace rate, else the workspace's.
   * Undefined when the workspace read did not include them.
   */
  readonly fallbackRate: Money | undefined;
  readonly reads: readonly Read[];
  /** Reads that came back incomplete or failed. A conclusion that needs them is not drawn. */
  readonly gaps: readonly string[];
  /** Whether the entry list is complete for the window. */
  readonly entriesComplete: boolean;
}

export type EvidenceKind = "entry" | "setting" | "member" | "project" | "read";

/** A record the doctor read, in words. */
export interface Evidence {
  readonly id: string;
  readonly kind: EvidenceKind;
  /** The read that returned it. */
  readonly read: string;
  readonly text: string;
}

export interface Finding {
  readonly cause: Cause;
  readonly title: string;
  /** Words a support agent can pass to the customer. */
  readonly explanation: string;
  readonly next: string;
  /** IDs in Diagnosis.evidence. */
  readonly evidence: readonly string[];
}

/** The model's claim that an operation only reads. */
export interface ReadClaim {
  readonly operation: OperationName;
  readonly claim: string;
  readonly label: string;
}

export interface Diagnosis {
  readonly symptom: Symptom;
  readonly subject: { readonly id: string; readonly name: string };
  readonly window: Snapshot["window"];
  readonly findings: readonly Finding[];
  readonly evidence: readonly Evidence[];
  readonly reads: readonly Read[];
  readonly gaps: readonly string[];
  readonly readOnly: readonly ReadClaim[];
  /** The whole answer in words, for the person who asked. */
  readonly answer: string;
}

/**
 * The behaviour model's effect claim for each operation, or a throw if any of them may write.
 * The doctor runs only with operations the model records as reads.
 */
export function readOnlyProof(
  operations: readonly OperationName[],
): readonly ReadClaim[] {
  return operations.map((operation) => {
    const effect = behavior(operation).effect.find((claim) =>
      claim.id.endsWith(".effect"),
    );
    const kind =
      effect?.value &&
      typeof effect.value === "object" &&
      "kind" in effect.value
        ? effect.value.kind
        : undefined;
    if (!effect || kind !== "read" || effect.label === "unknown")
      throw new Error(
        `The behaviour model does not record ${operation} as a read.`,
      );
    return { operation, claim: effect.id, label: effect.label };
  });
}
