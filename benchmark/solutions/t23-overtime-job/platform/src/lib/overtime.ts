/** The storage collection that keeps the result of the last finished run for each week, by its Monday. */
export const RESULTS = "overtime";

// A type alias, not an interface: ctx.storage takes a JSON value, and only an alias is assignable to one.
export type Overtime = {
  weekStart: string;
  users: { userId: string; hours: number; overtimeHours: number }[];
};

const DAY = 86_400_000;

/** The last of the 7 UTC days that start on `weekStart`. */
export const lastDay = (weekStart: string) =>
  new Date(Date.parse(`${weekStart}T00:00:00Z`) + 6 * DAY)
    .toISOString()
    .slice(0, 10);
