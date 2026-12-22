import { createHash } from "node:crypto";

/** A person of the source system. */
export interface SourcePerson {
  readonly id: string;
  readonly name: string;
  readonly email?: string;
}

/** A project of the source system. */
export interface SourceProject {
  readonly id: string;
  readonly name: string;
}

/**
 * One time entry as every adapter hands it to the engine. Times are UTC instants in whole seconds. `billable` is the
 * state the engine writes: an adapter writes a billable row without a rate as non-billable, as the Harvest migrator does,
 * because Clockify would bill it at the workspace default rate.
 */
export interface SourceEntry {
  readonly id: string;
  readonly personId: string;
  readonly projectId?: string;
  readonly notes?: string;
  /** The day of the entry in the source, YYYY-MM-DD. */
  readonly date: string;
  readonly start: string;
  readonly end: string;
  readonly billable: boolean;
  /** Billable rate in cents per hour. */
  readonly billableRateCents?: number;
  /** Cost rate in cents per hour. */
  readonly costRateCents?: number;
}

/** A source row the adapter left out, with the reason the report shows. */
export interface SourceSkip {
  readonly id: string;
  readonly reason: string;
}

export type SourceKind = "harvest" | "csv";

/** Everything one read of a source produced. The engine never reads the source again. */
export interface SourceSnapshot {
  readonly source: SourceKind;
  /** The account of the source. Receipts are kept per source, account and workspace. */
  readonly accountId: string;
  readonly people: readonly SourcePerson[];
  readonly projects: readonly SourceProject[];
  readonly entries: readonly SourceEntry[];
  readonly skipped: readonly SourceSkip[];
}

/** A refusal of a source read, with a stable code and a message for the admin. */
export interface SourceRefusal {
  readonly refused: string;
  readonly message: string;
}

/** A source adapter turns one input into a snapshot. Adding a source means writing one of these. */
export interface SourceAdapter<Input> {
  readonly source: SourceKind;
  read(input: Input): Promise<SourceSnapshot | SourceRefusal>;
}

export function isRefusal(
  value: SourceSnapshot | SourceRefusal,
): value is SourceRefusal {
  return "refused" in value;
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** The hash a receipt keeps, so a later read can tell whether the source changed the entry since it was written. */
export function payloadHash(entry: SourceEntry): string {
  return sha256(
    JSON.stringify([
      entry.personId,
      entry.projectId ?? null,
      entry.notes ?? null,
      entry.start,
      entry.end,
      entry.billable,
      entry.billableRateCents ?? null,
      entry.costRateCents ?? null,
    ]),
  );
}

/** A stable digest of any JSON value. Object keys are sorted. */
export function digest(value: unknown): string {
  return sha256(
    JSON.stringify(value, (_key, item: unknown) =>
      item && typeof item === "object" && !Array.isArray(item)
        ? Object.fromEntries(
            Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1)),
          )
        : item,
    ),
  );
}

/** Seconds of an entry. */
export function seconds(entry: { start: string; end: string }): number {
  return Math.round((Date.parse(entry.end) - Date.parse(entry.start)) / 1_000);
}

/** The billable amount of an entry in cents, as Clockify computes it from the hourly rate. */
export function billableCents(
  entry: Pick<SourceEntry, "billable" | "billableRateCents"> & {
    start: string;
    end: string;
  },
): number {
  if (!entry.billable || !entry.billableRateCents) return 0;
  return Math.round((entry.billableRateCents * seconds(entry)) / 3_600);
}

/** An instant as Clockify takes it: UTC, whole seconds, no fraction. */
export function iso(instant: number): string {
  return new Date(Math.floor(instant / 1_000) * 1_000)
    .toISOString()
    .replace(".000Z", "Z");
}

/** The zone's offset from UTC at an instant, in ms. */
function offsetAt(instant: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(instant);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((item) => item.type === type)?.value);
  return (
    Date.UTC(
      part("year"),
      part("month") - 1,
      part("day"),
      part("hour"),
      part("minute"),
    ) -
    Math.floor(instant / 60_000) * 60_000
  );
}

/**
 * The instant of a wall-clock minute of a day in a time zone. The offset is the one in force at that minute, not at
 * midnight, so a time after a daylight-saving change on the same day is right.
 */
export function wallClock(day: string, minutes: number, timeZone: string) {
  const wall = Date.parse(`${day}T00:00:00Z`) + minutes * 60_000;
  return wall - offsetAt(wall - offsetAt(wall, timeZone), timeZone);
}

/** The day of an instant in a time zone, YYYY-MM-DD. */
export function dayIn(instant: number, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(instant);
}

export function validZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
}

/** Fold a name for matching: case and spacing do not count. */
export function fold(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLowerCase();
}
