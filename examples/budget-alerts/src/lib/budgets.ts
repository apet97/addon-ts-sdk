import {
  sql,
  sqlInt,
  sqlOptionalText,
  sqlText,
  type SqlDatabase,
  type SqlRow,
  type SqlStatement,
} from "@apet97/clockify-addon-sdk/stores/sql";
import { clockHourIn } from "@apet97/clockify-addon-sdk/define";
import type { ClockifyRequestTypes } from "@apet97/clockify115-sdk";
import { dayIn, startOfDayIn } from "@apet97/clockify115-sdk/dates";
import { parseDuration } from "@apet97/clockify115-sdk/domain";

const DAY_MS = 86_400_000;
const DAYS = [
  "SUNDAY",
  "MONDAY",
  "TUESDAY",
  "WEDNESDAY",
  "THURSDAY",
  "FRIDAY",
  "SATURDAY",
] as const;
const MONTHS = [
  "JANUARY",
  "FEBRUARY",
  "MARCH",
  "APRIL",
  "MAY",
  "JUNE",
  "JULY",
  "AUGUST",
  "SEPTEMBER",
  "OCTOBER",
  "NOVEMBER",
  "DECEMBER",
] as const;
const INTERVALS: Partial<Record<string, Reset>> = {
  WEEKLY: "week",
  MONTHLY: "month",
  YEARLY: "year",
};
const RESETS = ["none", "week", "month", "year"] as const;
const MONDAY = 1;
const MAX_PERCENT = 1000;
const MAX_THRESHOLDS = 10;
/** Thresholds of a workspace that has not saved its own. */
export const DEFAULT_THRESHOLDS = [50, 80, 100] as const;
/** The time zone of budget periods in a workspace that has not saved its own. */
export const DEFAULT_TIME_ZONE = "UTC";
/** A budget without a reset counts every entry since this day. */
export const LIFETIME_FIRST_DAY = "2000-01-01";

/** When a budget starts again: never, or each week, month or year. */
export type Reset = (typeof RESETS)[number];

/** A time budget in seconds or a money budget in minor units, from a project's estimate in Clockify. */
export interface Budget {
  readonly projectId: string;
  readonly projectName: string;
  readonly unit: "time" | "money";
  readonly amount: number;
  /** A time budget that counts only billable entries. */
  readonly billableOnly: boolean;
  /** A money budget that Clockify also charges with expenses, which this add-on does not count. */
  readonly expenses: boolean;
  readonly reset: Reset;
  /** The month of a yearly reset, from 1. */
  readonly resetMonth: number;
  /** The weekday of a weekly reset, from 0 for Sunday, or the day of the month of a monthly or yearly reset. */
  readonly resetDay: number;
  readonly resetHour: number;
}

/** What the report said about money in the budget period. A role that cannot see rates gets hidden amounts. */
export type Spent =
  | {
      readonly kind: "known";
      readonly minor: number;
      /** Null when the period has no billable amounts yet. */
      readonly currency: string | null;
    }
  | { readonly kind: "hidden" }
  | { readonly kind: "mixed" };

/** The highest threshold that use had already reached when the add-on first saw the budget, while use stays at it. */
export type OverAtSetup =
  | { readonly kind: "none" }
  | { readonly kind: "threshold"; readonly percent: number };

/** A budget as the last recompute evaluated it, and its use at the last evaluation. */
export type Tracked = Budget & {
  /** The time zone of its periods. Null until a recompute has evaluated the budget. */
  readonly timeZone: string | null;
  readonly periodStart: number | null;
  /** When a recompute last evaluated it. */
  readonly recomputedAt: number | null;
  readonly used: number | null;
  readonly spent: Spent | undefined;
  readonly overAtSetup: OverAtSetup;
};

/** The settings of a workspace. Without a destination, alerts are only listed. */
export interface Config {
  readonly thresholds: readonly number[];
  readonly destination: string | null;
  readonly timeZone: string;
  /** How many times an admin saved the settings. */
  readonly saves: number;
}

/** A budget period: from `hour` on `firstDay` to `hour` on `nextDay`, both local, and the same as instants. */
export interface Period {
  readonly firstDay: string;
  /** The first day of the next period. Null without a reset: then the only period never ends. */
  readonly nextDay: string | null;
  readonly hour: number;
  readonly start: number;
  /** The start of the next period. */
  readonly end: number | null;
}

/** A period to compare with the thresholds of its budget. A money budget needs what the report says about the period. */
export interface Check {
  readonly period: Period;
  readonly spent?: Spent;
}

/** A raised alert and how it is delivered. */
export interface Alert {
  readonly id: string;
  readonly number: number;
  readonly projectId: string;
  readonly projectName: string;
  readonly unit: "time" | "money";
  readonly percent: number;
  readonly periodStart: number;
  /** Null without a reset, and in an alert of a release that did not store it. */
  readonly periodEnd: number | null;
  readonly crossing: number;
  readonly used: number;
  readonly budget: number;
  readonly currency: string | null;
  readonly raisedAt: number;
  readonly delivery:
    "pending" | "blocked" | "delivered" | "refused" | "uncertain" | "unsent";
  readonly reason: string | null;
  readonly acknowledgedAt: number | null;
}

/** Fail on a variant that a switch does not handle. */
export function assertNever(value: never): never {
  throw new TypeError(`Unexpected variant ${JSON.stringify(value)}.`);
}

/** Require the SQL store that the spec declares. */
export function database(db: SqlDatabase | undefined): SqlDatabase {
  if (!db) throw new Error("This add-on needs its SQL store.");
  return db;
}

/** Read "50, 80, 100" as whole percentages, or say why they are invalid. */
export function thresholdsOf(
  text: string,
): readonly number[] | { readonly invalid: string } {
  const percents = text.split(",").map((part) => Number(part.trim()));
  if (
    percents.length > MAX_THRESHOLDS ||
    percents.some(
      (value) => !Number.isInteger(value) || value < 1 || value > MAX_PERCENT,
    )
  )
    return {
      invalid: `Enter up to ${MAX_THRESHOLDS} whole percentages from 1 to ${MAX_PERCENT}, separated by commas.`,
    };
  return [...new Set(percents)].sort((a, b) => a - b);
}

const shift = (day: string, days: number) =>
  new Date(Date.parse(day) + days * DAY_MS).toISOString().slice(0, 10);

/** A day of a month, or its last day when the month is shorter. Month 0 is December of the year before. */
function dayOf(year: number, month: number, day: number) {
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return new Date(Date.UTC(year, month - 1, Math.min(day, last)))
    .toISOString()
    .slice(0, 10);
}

/** The budget period that contains `now`. A reset day past the end of a month falls on its last day. */
export function periodOf(
  budget: Pick<Budget, "reset" | "resetMonth" | "resetDay" | "resetHour">,
  timeZone: string,
  now: number,
): Period {
  const { reset, resetMonth, resetDay, resetHour: hour } = budget;
  const today = dayIn(now, timeZone);
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  /** The reset day of this week, month or year, or of the one `step` later. */
  let resetIn: (step: number) => string;
  switch (reset) {
    case "none":
      return {
        firstDay: LIFETIME_FIRST_DAY,
        nextDay: null,
        hour: 0,
        start: Date.parse(startOfDayIn(LIFETIME_FIRST_DAY, timeZone)),
        end: null,
      };
    case "week": {
      const weekday = new Date(Date.parse(today)).getUTCDay();
      resetIn = (step) =>
        shift(today, step * 7 - ((weekday - resetDay + 7) % 7));
      break;
    }
    case "month":
      resetIn = (step) => dayOf(year, month + step, resetDay);
      break;
    case "year":
      resetIn = (step) => dayOf(year + step, resetMonth, resetDay);
      break;
    default:
      return assertNever(reset);
  }
  const at = (day: string) => Date.parse(clockHourIn(day, hour, timeZone));
  // Until the hour of its reset day, the period before still runs.
  const step = at(resetIn(0)) <= now ? 0 : -1;
  const [firstDay, nextDay] = [resetIn(step), resetIn(step + 1)];
  return { firstDay, nextDay, hour, start: at(firstDay), end: at(nextDay) };
}

/** The time zone, first, and the reset that decide when the periods of a budget start. */
function scheduleOf(budget: Budget, timeZone: string): string {
  const { reset, resetMonth, resetDay, resetHour } = budget;
  switch (reset) {
    case "none":
      return [timeZone, reset].join("|");
    case "week":
    case "month":
      return [timeZone, reset, resetDay, resetHour].join("|");
    case "year":
      return [timeZone, reset, resetMonth, resetDay, resetHour].join("|");
    default:
      return assertNever(reset);
  }
}

type Project = Pick<
  ClockifyRequestTypes.Project,
  | "id"
  | "name"
  | "archived"
  | "timeEstimate"
  | "budgetEstimate"
  | "estimateReset"
>;

function resetOf(
  option: string | null | undefined,
  schedule: Project["estimateReset"],
  weekStart: unknown,
) {
  const reset = INTERVALS[option ?? ""] ?? "none";
  const same = schedule?.interval === option ? schedule : undefined;
  const workspaceDay = DAYS.findIndex((day) => day === weekStart);
  const weekday = DAYS.findIndex((day) => day === same?.dayOfWeek);
  const month = MONTHS.findIndex((name) => name === same?.month);
  const hour = same?.hour ?? 0;
  return {
    reset,
    resetMonth: month < 0 ? 1 : month + 1,
    resetDay:
      reset === "week"
        ? weekday >= 0
          ? weekday
          : workspaceDay >= 0
            ? workspaceDay
            : MONDAY
        : Math.min(Math.max(same?.dayOfMonth ?? 1, 1), 31),
    resetHour: Number.isInteger(hour) && hour >= 0 && hour < 24 ? hour : 0,
  };
}

/**
 * The active, manual time and money estimates of unarchived projects. A weekly reset without its own weekday starts
 * on the workspace's first day of the week. Estimates that Clockify sums from tasks are skipped.
 */
export function budgetsOf(
  projects: readonly Project[],
  weekStart: unknown,
): Budget[] {
  const found: Budget[] = [];
  for (const project of projects) {
    const { id, name, archived, timeEstimate, budgetEstimate, estimateReset } =
      project;
    if (!id || archived) continue;
    const projectName = name || id;
    if (
      timeEstimate?.active &&
      timeEstimate.type === "MANUAL" &&
      timeEstimate.estimate?.startsWith("P")
    ) {
      const seconds = parseDuration(timeEstimate.estimate);
      if (seconds > 0)
        found.push({
          projectId: id,
          projectName,
          unit: "time",
          amount: seconds,
          billableOnly: timeEstimate.includeNonBillable === false,
          expenses: false,
          ...resetOf(timeEstimate.resetOption, estimateReset, weekStart),
        });
    }
    const minor = budgetEstimate?.estimate ?? 0;
    if (
      budgetEstimate?.active &&
      budgetEstimate.type === "MANUAL" &&
      Number.isSafeInteger(minor) &&
      minor > 0
    )
      found.push({
        projectId: id,
        projectName,
        unit: "money",
        amount: minor,
        billableOnly: false,
        expenses: budgetEstimate.includeExpenses === true,
        ...resetOf(budgetEstimate.resetOption, estimateReset, weekStart),
      });
  }
  return found;
}

/** The saved settings of a workspace, or the defaults. */
export async function configOf(
  db: SqlDatabase,
  workspaceId: string,
): Promise<Config> {
  const row = (
    await db.run(
      sql(
        "SELECT thresholds, destination, time_zone, saves FROM config WHERE workspace_id = ?",
        [workspaceId],
      ),
    )
  ).at(0);
  if (!row)
    return {
      thresholds: DEFAULT_THRESHOLDS,
      destination: null,
      timeZone: DEFAULT_TIME_ZONE,
      saves: 0,
    };
  const thresholds = thresholdsOf(sqlText(row.thresholds, "thresholds"));
  if ("invalid" in thresholds)
    throw new TypeError("The saved thresholds are invalid.");
  return {
    thresholds,
    destination: sqlOptionalText(row.destination, "destination") ?? null,
    timeZone: sqlText(row.time_zone, "time_zone"),
    saves: sqlInt(row.saves, "saves"),
  };
}

function trackedOf(row: SqlRow): Tracked {
  const reset = RESETS.find((value) => value === row.reset);
  if (!reset) throw new TypeError(`Unknown reset ${String(row.reset)}.`);
  const unit = row.unit === "money" ? "money" : "time";
  const amounts = sqlOptionalText(row.amounts, "amounts");
  const used = row.used === null ? null : sqlInt(row.used, "used");
  return {
    projectId: sqlText(row.project_id, "project_id"),
    projectName: sqlText(row.project_name, "project_name"),
    unit,
    amount: sqlInt(row.amount, "amount"),
    billableOnly: sqlInt(row.billable_only, "billable_only") === 1,
    expenses: sqlInt(row.expenses, "expenses") === 1,
    reset,
    resetMonth: sqlInt(row.reset_month, "reset_month"),
    resetDay: sqlInt(row.reset_day, "reset_day"),
    resetHour: sqlInt(row.reset_hour, "reset_hour"),
    recomputedAt:
      row.recomputed_at === null
        ? null
        : sqlInt(row.recomputed_at, "recomputed_at"),
    timeZone:
      sqlOptionalText(row.schedule, "schedule")?.split("|").at(0) ?? null,
    periodStart:
      row.period_start === null
        ? null
        : sqlInt(row.period_start, "period_start"),
    used,
    spent:
      amounts === "known" && used !== null
        ? {
            kind: "known",
            minor: used,
            currency: sqlOptionalText(row.currency, "currency") ?? null,
          }
        : amounts === "hidden" || amounts === "mixed"
          ? { kind: amounts }
          : undefined,
    overAtSetup:
      row.over_at_setup === null
        ? { kind: "none" }
        : {
            kind: "threshold",
            percent: sqlInt(row.over_at_setup, "over_at_setup"),
          },
  };
}

/** The budgets of a workspace, or of one project. */
export async function budgets(
  db: SqlDatabase,
  workspaceId: string,
  projectId?: string,
): Promise<Tracked[]> {
  const rows = await db.run(
    sql(
      `SELECT b.*, (SELECT MAX(t.percent) FROM thresholds t WHERE t.workspace_id = b.workspace_id AND t.project_id = b.project_id AND t.unit = b.unit AND t.period_start = b.period_start AND t.state = 'baseline') AS over_at_setup FROM budgets b WHERE b.workspace_id = ?${projectId === undefined ? "" : " AND b.project_id = ?"}`,
      projectId === undefined ? [workspaceId] : [workspaceId, projectId],
    ),
  );
  return rows.map(trackedOf);
}

/**
 * Add the budgets that are new in the projects, and drop those that are gone with their thresholds. A known budget keeps
 * its row until `evaluate` changes it together with its use, so a webhook never compares old use with a new estimate.
 */
export async function saveBudgets(
  db: SqlDatabase,
  workspaceId: string,
  found: readonly Budget[],
): Promise<void> {
  const keep = new Set(found.map(({ projectId, unit }) => projectId + unit));
  const gone = (await budgets(db, workspaceId)).filter(
    ({ projectId, unit }) => !keep.has(projectId + unit),
  );
  await db.atomic([
    ...found.map((budget) =>
      sql(
        "INSERT INTO budgets (workspace_id, project_id, unit, project_name, amount, billable_only, expenses, reset, reset_month, reset_day, reset_hour) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (workspace_id, project_id, unit) DO NOTHING",
        [
          workspaceId,
          budget.projectId,
          budget.unit,
          budget.projectName,
          budget.amount,
          budget.billableOnly ? 1 : 0,
          budget.expenses ? 1 : 0,
          budget.reset,
          budget.resetMonth,
          budget.resetDay,
          budget.resetHour,
        ],
      ),
    ),
    ...gone.flatMap(({ projectId, unit }) =>
      ["budgets", "thresholds"].map((table) =>
        sql(
          `DELETE FROM ${table} WHERE workspace_id = ? AND project_id = ? AND unit = ?`,
          [workspaceId, projectId, unit],
        ),
      ),
    ),
  ]);
}

/**
 * Note moments in ended periods of a project whose use may have changed, for the next recompute. A moment that a running
 * recompute has taken is noted again, because that recompute may have read the report before the change.
 */
export async function noteLate(
  db: SqlDatabase,
  workspaceId: string,
  projectId: string,
  moments: readonly number[],
): Promise<void> {
  if (moments.length)
    await db.atomic(
      moments.map((moment) =>
        sql(
          "INSERT INTO late_changes (workspace_id, project_id, moment, taken) VALUES (?, ?, ?, 0) ON CONFLICT (workspace_id, project_id, moment) DO UPDATE SET taken = 0",
          [workspaceId, projectId, moment],
        ),
      ),
    );
}

/** Take the noted moments of each project. `dropLate` drops them when their periods are evaluated. */
export async function takeLate(
  db: SqlDatabase,
  workspaceId: string,
): Promise<ReadonlyMap<string, readonly number[]>> {
  const [, rows = []] = await db.atomic([
    sql("UPDATE late_changes SET taken = 1 WHERE workspace_id = ?", [
      workspaceId,
    ]),
    sql("SELECT project_id, moment FROM late_changes WHERE workspace_id = ?", [
      workspaceId,
    ]),
  ]);
  const taken = new Map<string, number[]>();
  for (const row of rows) {
    const projectId = sqlText(row.project_id, "project_id");
    const moments = taken.get(projectId) ?? [];
    taken.set(projectId, [...moments, sqlInt(row.moment, "moment")]);
  }
  return taken;
}

/** Drop the moments that `takeLate` took and that were not noted again since. */
export const dropLate = (workspaceId: string): SqlStatement =>
  sql("DELETE FROM late_changes WHERE workspace_id = ? AND taken = 1", [
    workspaceId,
  ]);

/**
 * The periods that a recompute evaluates, oldest first: each ended one whose use can have changed since its last
 * evaluation, and the one that runs now. An ended period is due when it has one of the `late` moments, or an entry that
 * - started after the start of the period that was evaluated last, so nobody evaluated its period after the end,
 * - was corrected by the job since the last recompute, because its webhook was lost, or
 * - still runs.
 * A budget that is new or has another schedule than at the last recompute has no ended period to compare with.
 */
export async function duePeriods(
  db: SqlDatabase,
  workspaceId: string,
  budget: Budget,
  timeZone: string,
  now: number,
  late: readonly number[],
): Promise<Period[]> {
  const running = periodOf(budget, timeZone, now);
  const due = [running];
  let { start } = running;
  while (budget.reset !== "none") {
    const [known] = await db.run(
      sql(
        "SELECT (SELECT MAX(e.started_at) FROM time_entries e WHERE e.workspace_id = b.workspace_id AND e.project_id = b.project_id AND e.started_at < ? AND (e.started_at >= b.period_start OR e.observed_at >= b.recomputed_at OR (e.ended_at IS NULL AND e.gone = 0))) AS latest FROM budgets b WHERE b.workspace_id = ? AND b.project_id = ? AND b.unit = ? AND b.schedule = ?",
        [
          start,
          workspaceId,
          budget.projectId,
          budget.unit,
          scheduleOf(budget, timeZone),
        ],
      ),
    );
    if (!known) break;
    const earlier = late.filter((moment) => moment < start);
    if (known.latest !== null) earlier.push(sqlInt(known.latest, "latest"));
    if (!earlier.length) break;
    const period = periodOf(budget, timeZone, Math.max(...earlier));
    due.unshift(period);
    ({ start } = period);
  }
  return due;
}

/** The seconds of an entry that has started. A running timer counts until now. */
const COUNTED_SECONDS =
  "CAST((COALESCE(e.ended_at, ?) - e.started_at) / 1000 AS BIGINT)";

/**
 * Compare a budget with its thresholds in each period of `checks`, oldest first. The last one is the period that runs now.
 *
 * Each threshold has a state in each period. A threshold that has none in any earlier period is `unseen` until the use is
 * known. Then it is `baseline` if use has already reached it, with no alert, and `armed` if not. In every later period it
 * starts `armed`. An armed threshold is `crossed` when use reaches it, which adds one alert, numbered in the workspace.
 * Each other state is armed again when use falls below the threshold.
 *
 * The budget row goes through the periods and ends at the one that runs. It holds the estimate and the schedule of its
 * last evaluation: the time zone and the reset. Only a caller that just reconciled the entries (`reconciled`) can change
 * them, because an entry whose webhook was lost can be missing before that. The ended periods are compared before that
 * change, so with the estimate that the add-on knew until now. When the change moves the start of the running period, every
 * threshold is `unseen` again. An evaluation under another schedule, or of an earlier period, changes nothing.
 *
 * The first statement locks the workspace's settings row, so evaluations of one workspace run one after another and
 * each sees the last committed entries. A time budget sums the entries in the projection that have started; a money budget
 * takes `spent` from the report. Returns the alerts this call added.
 */
export async function evaluate(
  db: SqlDatabase,
  workspaceId: string,
  budget: Budget,
  config: Config,
  checks: readonly Check[],
  now: number,
  { reconciled = false }: { readonly reconciled?: boolean } = {},
): Promise<{ readonly id: string; readonly pending: boolean }[]> {
  const running = checks.at(-1);
  if (!running) return [];
  const { start } = running.period;
  const key = [workspaceId, budget.projectId, budget.unit];
  const schedule = scheduleOf(budget, config.timeZone);
  const current = `workspace_id = ? AND project_id = ? AND unit = ? AND ((schedule = ? AND period_start <= ?)${reconciled ? " OR schedule IS NULL OR schedule <> ?" : ""})`;
  const currentKey = [
    ...key,
    schedule,
    start,
    ...(reconciled ? [schedule] : []),
  ];
  const statements: SqlStatement[] = [
    sql(
      "INSERT INTO config (workspace_id, thresholds, time_zone, evaluated_at) VALUES (?, ?, ?, ?) ON CONFLICT (workspace_id) DO UPDATE SET evaluated_at = excluded.evaluated_at",
      [workspaceId, DEFAULT_THRESHOLDS.join(", "), DEFAULT_TIME_ZONE, now],
    ),
  ];
  if (reconciled)
    // The states of another schedule go. Those of the running period stay when it starts where the last one did.
    statements.push(
      sql(
        "DELETE FROM thresholds WHERE workspace_id = ? AND project_id = ? AND unit = ? AND NOT EXISTS (SELECT 1 FROM budgets b WHERE b.workspace_id = thresholds.workspace_id AND b.project_id = thresholds.project_id AND b.unit = thresholds.unit AND (b.schedule = ? OR (b.period_start = ? AND thresholds.period_start = ?)))",
        [...key, schedule, start, start],
      ),
    );
  // The newest period gets its states first: a threshold that is new in all of them is unseen in all of them.
  for (const { period } of [...checks].reverse())
    for (const percent of config.thresholds)
      statements.push(
        sql(
          `INSERT INTO thresholds (workspace_id, project_id, unit, percent, period_start, state, crossings) SELECT workspace_id, project_id, unit, CAST(? AS INTEGER), CAST(? AS BIGINT), CASE WHEN EXISTS (SELECT 1 FROM thresholds t WHERE t.workspace_id = budgets.workspace_id AND t.project_id = budgets.project_id AND t.unit = budgets.unit AND t.percent = ? AND t.period_start < ?) THEN 'armed' ELSE 'unseen' END, 0 FROM budgets WHERE ${current} ON CONFLICT (workspace_id, project_id, unit, percent, period_start) DO NOTHING`,
          [percent, period.start, percent, period.start, ...currentKey],
        ),
      );
  const reached = (relation: "<" | ">=") =>
    `EXISTS (SELECT 1 FROM budgets b WHERE b.workspace_id = thresholds.workspace_id AND b.project_id = thresholds.project_id AND b.unit = thresholds.unit AND b.period_start = thresholds.period_start AND b.used * 100 ${relation} b.amount * thresholds.percent)`;
  for (const check of checks) {
    const { period, spent } = check;
    if (reconciled && check === running)
      statements.push(
        sql(
          `UPDATE budgets SET project_name = ?, amount = ?, billable_only = ?, expenses = ?, reset = ?, reset_month = ?, reset_day = ?, reset_hour = ?, recomputed_at = ? WHERE ${current}`,
          [
            budget.projectName,
            budget.amount,
            budget.billableOnly ? 1 : 0,
            budget.expenses ? 1 : 0,
            budget.reset,
            budget.resetMonth,
            budget.resetDay,
            budget.resetHour,
            now,
            ...currentKey,
          ],
        ),
      );
    statements.push(
      budget.unit === "time"
        ? sql(
            `UPDATE budgets SET schedule = ?, period_start = ?, used = CAST((SELECT COALESCE(SUM(${COUNTED_SECONDS}), 0) FROM time_entries e WHERE e.workspace_id = budgets.workspace_id AND e.project_id = budgets.project_id AND e.gone = 0 AND e.started_at >= ? AND e.started_at < ? AND (budgets.billable_only = 0 OR e.billable = 1)) AS BIGINT) WHERE ${current}`,
            [
              schedule,
              period.start,
              now,
              period.start,
              Math.min(now + 1, period.end ?? Infinity),
              ...currentKey,
            ],
          )
        : sql(
            `UPDATE budgets SET schedule = ?, period_start = ?, amounts = ?, used = ?, currency = ? WHERE ${current}`,
            [
              schedule,
              period.start,
              spent?.kind ?? null,
              spent?.kind === "known" ? spent.minor : null,
              spent?.kind === "known" ? spent.currency : null,
              ...currentKey,
            ],
          ),
    );
    for (const percent of config.thresholds) {
      const state = [...key, percent, period.start];
      statements.push(
        sql(
          `UPDATE thresholds SET state = 'armed' WHERE workspace_id = ? AND project_id = ? AND unit = ? AND percent = ? AND period_start = ? AND state <> 'armed' AND ${reached("<")}`,
          state,
        ),
        sql(
          `UPDATE thresholds SET state = 'baseline' WHERE workspace_id = ? AND project_id = ? AND unit = ? AND percent = ? AND period_start = ? AND state = 'unseen' AND ${reached(">=")}`,
          state,
        ),
        // The alerts keep the count of crossings: a period can come back after a change of the schedule or thresholds.
        sql(
          `UPDATE thresholds SET state = 'crossed', crossings = 1 + (SELECT COALESCE(MAX(a.crossing), 0) FROM alerts a WHERE a.workspace_id = thresholds.workspace_id AND a.project_id = thresholds.project_id AND a.unit = thresholds.unit AND a.period_start = thresholds.period_start AND a.percent = thresholds.percent) WHERE workspace_id = ? AND project_id = ? AND unit = ? AND percent = ? AND period_start = ? AND state = 'armed' AND ${reached(">=")}`,
          state,
        ),
        sql(
          "INSERT INTO alerts (workspace_id, alert_id, number, project_id, project_name, unit, percent, period_start, period_end, crossing, used, budget, currency, raised_at, delivery) SELECT t.workspace_id, CAST(? AS TEXT), (SELECT COALESCE(MAX(a.number), 0) + 1 FROM alerts a WHERE a.workspace_id = t.workspace_id), t.project_id, b.project_name, t.unit, t.percent, t.period_start, CAST(? AS BIGINT), t.crossings, b.used, b.amount, b.currency, CAST(? AS BIGINT), (SELECT CASE WHEN c.destination IS NULL THEN 'unsent' ELSE 'pending' END FROM config c WHERE c.workspace_id = t.workspace_id) FROM thresholds t JOIN budgets b ON b.workspace_id = t.workspace_id AND b.project_id = t.project_id AND b.unit = t.unit AND b.period_start = t.period_start WHERE t.workspace_id = ? AND t.project_id = ? AND t.unit = ? AND t.percent = ? AND t.period_start = ? AND t.state = 'crossed' AND b.used IS NOT NULL ON CONFLICT (workspace_id, project_id, unit, period_start, percent, crossing) DO NOTHING RETURNING alert_id, delivery",
          [crypto.randomUUID(), period.end, now, ...state],
        ),
      );
    }
  }
  const results = await db.atomic(statements);
  return results.flat().map((row) => ({
    id: sqlText(row.alert_id, "alert_id"),
    pending: row.delivery === "pending",
  }));
}

function alertOf(row: SqlRow): Alert {
  const delivery = (
    [
      "pending",
      "blocked",
      "delivered",
      "refused",
      "uncertain",
      "unsent",
    ] as const
  ).find((value) => value === row.delivery);
  if (!delivery)
    throw new TypeError(`Unknown delivery ${String(row.delivery)}.`);
  return {
    id: sqlText(row.alert_id, "alert_id"),
    number: sqlInt(row.number, "number"),
    projectId: sqlText(row.project_id, "project_id"),
    projectName: sqlText(row.project_name, "project_name"),
    unit: row.unit === "money" ? "money" : "time",
    percent: sqlInt(row.percent, "percent"),
    periodStart: sqlInt(row.period_start, "period_start"),
    periodEnd:
      row.period_end === null ? null : sqlInt(row.period_end, "period_end"),
    crossing: sqlInt(row.crossing, "crossing"),
    used: sqlInt(row.used, "used"),
    budget: sqlInt(row.budget, "budget"),
    currency: sqlOptionalText(row.currency, "currency") ?? null,
    raisedAt: sqlInt(row.raised_at, "raised_at"),
    delivery,
    reason: sqlOptionalText(row.reason, "reason") ?? null,
    acknowledgedAt:
      row.acknowledged_at === null
        ? null
        : sqlInt(row.acknowledged_at, "acknowledged_at"),
  };
}

/** How many alerts a workspace has. */
export async function alertCount(
  db: SqlDatabase,
  workspaceId: string,
): Promise<number> {
  const [row] = await db.run(
    sql("SELECT COUNT(*) AS n FROM alerts WHERE workspace_id = ?", [
      workspaceId,
    ]),
  );
  return sqlInt(row?.n, "n");
}

/** The most alerts that the page lists, and that its form offers to acknowledge at once. */
export const LISTED_ALERTS = 100;

/** The most recent alerts of a workspace, newest first: all, or those that nobody acknowledged. */
export async function alerts(
  db: SqlDatabase,
  workspaceId: string,
  { unacknowledged = false } = {},
): Promise<Alert[]> {
  const rows = await db.run(
    sql(
      `SELECT * FROM alerts WHERE workspace_id = ?${unacknowledged ? " AND acknowledged_at IS NULL" : ""} ORDER BY number DESC LIMIT ?`,
      [workspaceId, LISTED_ALERTS],
    ),
  );
  return rows.map(alertOf);
}

/**
 * The oldest alert after number `after` whose delivery is open: `pending` goes out when it is due, and `blocked` after
 * an admin corrects the address or saves the settings again.
 */
export async function openAlert(
  db: SqlDatabase,
  workspaceId: string,
  after = 0,
): Promise<Alert | undefined> {
  const [row] = await db.run(
    sql(
      "SELECT * FROM alerts WHERE workspace_id = ? AND number > ? AND delivery IN ('pending', 'blocked') ORDER BY number LIMIT 1",
      [workspaceId, after],
    ),
  );
  return row && alertOf(row);
}

/** Each of these alerts, oldest first. An alert is read when its turn comes. */
export async function* openAlerts(
  db: SqlDatabase,
  workspaceId: string,
): AsyncGenerator<Alert> {
  let alert = await openAlert(db, workspaceId);
  while (alert) {
    yield alert;
    alert = await openAlert(db, workspaceId, alert.number);
  }
}
