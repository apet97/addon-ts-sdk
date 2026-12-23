/** Requests for time off of the kinds that are not whole days, as Clockify stores them (measured 2026-12-23). */
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** The policy that the emulator starts with. */
const POLICY = "000000000000000000000f01";

const iso = (at: number) => new Date(at).toISOString().replace(".000Z", "Z");
const whole = { halfDay: false, halfDayPeriod: "NOT_DEFINED", halfDayHours: null } as const;

/** A request for time off, for the emulator's `seed.timeOffRequests`. A type, because the seed takes any record. */
export type Absence = {
  readonly id: string;
  readonly policyId: string;
  readonly userId: string;
  readonly timeUnit: "DAYS" | "HOURS";
  readonly balanceDiff: number;
  readonly status: { readonly statusType: string };
  readonly timeOffPeriod: {
    readonly period: { readonly start: string; readonly end: string };
    readonly halfDay: boolean;
    readonly halfDayPeriod: "FIRST_HALF" | "SECOND_HALF" | "NOT_DEFINED";
    /** Clockify keeps the hours of a half day here, and the whole day in `period`. */
    readonly halfDayHours: { readonly start: string; readonly end: string } | null;
  };
};

/**
 * Approved time off of one person from `day` on, which is the midnight that begins a day for that person: the first half of a day, the second half of the next
 * one, twice some hours on the third, and the same hours on three days of the next week. An add-on that takes each
 * request for whole days shows it here, and so does one that knows a request by its person and day.
 */
export function absences(userId: string, day: number): Absence[] {
  const at = (days: number, hours: number) => iso(day + days * DAY + hours * HOUR);
  const row = (
    serial: number,
    timeUnit: Absence["timeUnit"],
    balanceDiff: number,
    timeOffPeriod: Absence["timeOffPeriod"],
  ): Absence => ({
    id: `5eedc90ff${String(serial).padStart(15, "0")}`,
    policyId: POLICY,
    userId,
    timeUnit,
    balanceDiff,
    status: { statusType: "APPROVED" },
    timeOffPeriod,
  });
  const half = (days: number, halfDayPeriod: "FIRST_HALF" | "SECOND_HALF") => ({
    period: { start: at(days, 0), end: iso(day + (days + 1) * DAY - 1_000) },
    halfDay: true,
    halfDayPeriod,
    halfDayHours:
      halfDayPeriod === "FIRST_HALF"
        ? { start: at(days, 9), end: at(days, 12.5) }
        : { start: at(days, 12.5), end: at(days, 16) },
  });
  return [
    row(1, "DAYS", 0.5, half(0, "FIRST_HALF")),
    row(2, "DAYS", 0.5, half(1, "SECOND_HALF")),
    row(3, "HOURS", 2, { period: { start: at(2, 9), end: at(2, 11) }, ...whole }),
    row(4, "HOURS", 1.5, { period: { start: at(2, 14), end: at(2, 15.5) }, ...whole }),
    row(5, "HOURS", 6, { period: { start: at(7, 10), end: at(9, 12) }, ...whole }),
  ];
}
