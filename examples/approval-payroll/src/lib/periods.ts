import { isDay, type WorkspaceData } from "@apet97/clockify-addon-sdk/define";

/** Collections in the installation's storage. Uninstall deletes them. */
export const PERIODS = "periods";
export const CONFIG = "config";
export const PEOPLE = "people";

const DAY_MS = 86_400_000;
/** A pay period is one week from Monday 00:00 UTC. */
export const PERIOD_MS = 7 * DAY_MS;
/** How often an update retries after another writer changed the same period first. */
const WRITE_ATTEMPTS = 8;

/** One person's time in a period, and a digest of the entries behind it. */
export interface Line {
  readonly userId: string;
  readonly name: string;
  /** The name with the email address, for a person whose name another one has too. The export keeps `name`. */
  readonly label?: string;
  readonly seconds: number;
  readonly digest: string;
}

/**
 * open: prepared and waiting for a manager. approved: a manager approved it. confirmed: payroll confirmed it
 * and the export is under way. exported: the payroll system has it. changed: the time changed after it was
 * prepared or approved and before any export was sent, so the approvals no longer count.
 */
export type Stage =
  "preparing" | "open" | "approved" | "confirmed" | "exported" | "changed";

/** Who did what, in order. system marks what the add-on did itself. */
export interface Transition {
  readonly event:
    | "prepare"
    | "prepared"
    | "approved"
    | "confirmed"
    | "retry"
    | "sending"
    | "exported"
    | "export-refused"
    | "export-uncertain"
    | "changed"
    | "changed-after-export";
  readonly by: string;
  readonly at: number;
  readonly digest?: string;
  readonly detail?: string;
}

export interface Decision {
  readonly by: string;
  readonly at: number;
  readonly digest: string;
}

/** queued: not sent yet. sending: the job may have sent it. uncertain: the answer was lost. */
export interface ExportState {
  readonly attempt: number;
  readonly status: "queued" | "sending" | "sent" | "refused" | "uncertain";
  readonly reason?: string;
  readonly at?: number;
}

export interface Period {
  readonly start: string;
  readonly stage: Stage;
  /** Counts preparations, so that a late prepare job cannot overwrite a newer one. */
  readonly preparation: number;
  readonly lines: readonly Line[];
  /** The digest of all lines: what the approvals cover. */
  readonly digest: string;
  readonly approval?: Decision;
  readonly confirmation?: Decision;
  readonly export?: ExportState;
  /** Export attempts so far, across preparations. Each attempt has its own job subject and send. */
  readonly attempts: number;
  /**
   * Set when time changed after a send was attempted, and removed when the answer says that the payroll system does not
   * have the batch. With it, the export is not sent again. digests holds the digest that
   * was last read for each person whose time changed, "" for no time left.
   */
  readonly changedAfterExport?: {
    readonly at: number;
    readonly digests: Readonly<Record<string, string>>;
  };
  readonly history: readonly Transition[];
}

export const SYSTEM = "system";

/** The Monday that starts the period of an instant, as YYYY-MM-DD. */
export function periodOf(at: number): string {
  const day = Math.floor(at / DAY_MS);
  // 1970-01-01 was a Thursday: day 0 is three days after a Monday.
  const monday = day - ((day + 3) % 7);
  return new Date(monday * DAY_MS).toISOString().slice(0, 10);
}

/** The first and the last instant (exclusive) of a period. */
export function bounds(start: string): { from: number; to: number } {
  const from = Date.parse(`${start}T00:00:00Z`);
  return { from, to: from + PERIOD_MS };
}

/** These periods in groups that follow one another without a gap, the first period of each group first. */
export function runsOf(periods: readonly Period[]): Period[][] {
  const runs: Period[][] = [];
  for (const period of periods.toSorted((a, b) => (a.start < b.start ? -1 : 1)))
    if (runs.at(-1)?.at(-1)?.start === periodOf(bounds(period.start).from - 1))
      runs.at(-1)!.push(period);
    else runs.push([period]);
  return runs;
}

/** A period start a person may name: a Monday whose week has ended. */
export function validPeriod(value: unknown, now: number): value is string {
  return (
    isDay(value) &&
    periodOf(Date.parse(`${value}T00:00:00Z`)) === value &&
    bounds(value).to <= now
  );
}

/** True once a send may have happened: from then on a change is flagged, not reopened. */
export function sendAttempted(period: Period): boolean {
  const status = period.export?.status;
  return status === "sending" || status === "sent" || status === "uncertain";
}

export async function readPeriod(
  storage: WorkspaceData,
  start: string,
): Promise<Period | undefined> {
  return (await storage.get<Period>(PERIODS, start))?.value;
}

/** All periods, newest first. */
export async function allPeriods(storage: WorkspaceData): Promise<Period[]> {
  const periods: Period[] = [];
  let after: string | undefined;
  do {
    const page = await storage.list<Period>(PERIODS, { after, limit: 100 });
    periods.push(...page.items.map(({ value }) => value));
    after = page.next;
  } while (after);
  return periods.reverse();
}

/**
 * Change one period with a compare-and-set write. change gets the stored period, or undefined, and returns the
 * new value, or a string to refuse without writing. A concurrent writer makes it read again and decide again.
 */
export async function update(
  storage: WorkspaceData,
  start: string,
  change: (current: Period | undefined) => Period | string,
): Promise<Period | string> {
  for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt++) {
    const stored = await storage.get<Period>(PERIODS, start);
    const next = change(stored?.value);
    if (typeof next === "string") return next;
    const written = await storage.put(PERIODS, start, next as never, {
      expectedRevision: stored?.revision ?? 0,
    });
    if (written.ok) return next;
  }
  return "Another change to this period happened at the same time. Try again.";
}

/** The digest of each person's time as the add-on last saw it: the lines, then what changed after the export. */
function lastSeen(period: Period): Map<string, string> {
  return new Map([
    ...period.lines.map(({ userId, digest }) => [userId, digest] as const),
    ...Object.entries(period.changedAfterExport?.digests ?? {}),
  ]);
}

/** The digest of each person's time in a full read of a period, "" for a person who has no time left in it. */
export function digestsOf(
  period: Period,
  lines: readonly Line[],
): Map<string, string> {
  return new Map([
    ...[...lastSeen(period).keys()].map((userId) => [userId, ""] as const),
    ...lines.map(({ userId, digest }) => [userId, digest] as const),
  ]);
}

/** The people whose digest here is another one than the period holds. */
export function changedIn(
  period: Period,
  digests: ReadonlyMap<string, string>,
): [userId: string, digest: string][] {
  const seen = lastSeen(period);
  return [...digests].filter(
    ([userId, digest]) => digest !== (seen.get(userId) ?? ""),
  );
}

/**
 * Record that people's time no longer matches what the period holds. digests is what Clockify answered for them, and
 * before is the period from before that read. When the time that differs was prepared or seen again in between, the
 * read can be the older of the two: superseded.
 */
export function flagChange(
  period: Period,
  before: Period,
  digests: ReadonlyMap<string, string>,
  at: number,
): Period | "unchanged" | "superseded" {
  if (period.stage === "preparing" || period.stage === "changed")
    return "unchanged";
  const changed = changedIn(period, digests);
  if (!changed.length) return "unchanged";
  const seen = lastSeen(period);
  const known = lastSeen(before);
  if (
    period.preparation !== before.preparation ||
    changed.some(([userId]) => seen.get(userId) !== known.get(userId))
  )
    return "superseded";
  if (sendAttempted(period))
    return {
      ...period,
      changedAfterExport: {
        at,
        digests: {
          ...period.changedAfterExport?.digests,
          ...Object.fromEntries(changed),
        },
      },
      history: [
        ...period.history,
        { event: "changed-after-export", by: SYSTEM, at },
      ],
    };
  return {
    ...period,
    stage: "changed",
    history: [...period.history, { event: "changed", by: SYSTEM, at }],
  };
}
