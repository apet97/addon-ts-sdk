import {
  sql,
  sqlInt,
  sqlOptionalText,
  sqlText,
  type SqlDatabase,
  type SqlRow,
  type SqlStatement,
} from "@apet97/clockify-addon-sdk/stores/sql";
import type { ClockifyRequestTypes } from "@apet97/clockify115-sdk";
import { startOfDayIn } from "@apet97/clockify115-sdk/dates";
import { parseDuration } from "@apet97/clockify115-sdk/domain";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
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

/** The start of the budget period that contains a moment: its local day and hour, and that instant. */
export interface Period {
  readonly firstDay: string;
  readonly hour: number;
  readonly start: number;
}

/** One observation of a time entry: what Clockify returned for it, or its deletion. */
export interface Observed {
  readonly id: string;
  readonly state: "finished" | "running" | "deleted";
  readonly projectId: string | null;
  readonly billable: boolean;
  readonly startedAt: number;
  readonly seconds: number;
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

/** The fields that change a total. Two observations with one version count the same. */
export function version(entry: Observed): string {
  return [
    entry.state,
    entry.projectId ?? "",
    entry.billable ? 1 : 0,
    entry.startedAt,
    entry.seconds,
  ].join("|");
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

/** The local calendar day of a moment in a time zone. */
export function localDay(at: number, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(at);
}

const shift = (day: string, days: number) =>
  new Date(Date.parse(day) + days * DAY_MS).toISOString().slice(0, 10);

function dayIn(year: number, month: number, day: number) {
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return new Date(Date.UTC(year, month - 1, Math.min(day, last)))
    .toISOString()
    .slice(0, 10);
}

function wallClock(at: number, timeZone: string): number {
  const time = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(at);
  return Date.parse(`${localDay(at, timeZone)}T${time}:00Z`);
}

/**
 * The instant a clock in the time zone shows `hour` on `day`, the first one if it does so twice. An hour that a clock
 * change skips is read with the offset before the change, as Clockify reads it.
 */
function instantOf(day: string, hour: number, timeZone: string): number {
  const elapsed = Date.parse(startOfDayIn(day, timeZone)) + hour * HOUR_MS;
  const wanted = Date.parse(day) + hour * HOUR_MS;
  const moved = elapsed + wanted - wallClock(elapsed, timeZone);
  return wallClock(moved, timeZone) === wanted ? moved : elapsed;
}

/** The start of the budget period that contains `now`. A reset day past the end of a month falls on its last day. */
export function periodOf(
  budget: Pick<Budget, "reset" | "resetMonth" | "resetDay" | "resetHour">,
  timeZone: string,
  now: number,
): Period {
  const { reset, resetMonth, resetDay, resetHour: hour } = budget;
  const at = (day: string) => instantOf(day, hour, timeZone);
  const today = localDay(now, timeZone);
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  let current: string;
  let previous: string;
  switch (reset) {
    case "none":
      return {
        firstDay: LIFETIME_FIRST_DAY,
        hour: 0,
        start: Date.parse(startOfDayIn(LIFETIME_FIRST_DAY, timeZone)),
      };
    case "week":
      current = shift(
        today,
        -((new Date(Date.parse(today)).getUTCDay() - resetDay + 7) % 7),
      );
      previous = shift(current, -7);
      break;
    case "month":
      current = dayIn(year, month, resetDay);
      previous =
        month === 1
          ? dayIn(year - 1, 12, resetDay)
          : dayIn(year, month - 1, resetDay);
      break;
    case "year":
      current = dayIn(year, resetMonth, resetDay);
      previous = dayIn(year - 1, resetMonth, resetDay);
      break;
    default:
      return assertNever(reset);
  }
  const firstDay = at(current) <= now ? current : previous;
  return { firstDay, hour, start: at(firstDay) };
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
  option: string | undefined,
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
    const minor = budgetEstimate?.estimate;
    if (
      budgetEstimate?.active &&
      budgetEstimate.type === "MANUAL" &&
      minor !== undefined &&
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
      `SELECT b.*, (SELECT MAX(t.percent) FROM thresholds t WHERE t.workspace_id = b.workspace_id AND t.project_id = b.project_id AND t.unit = b.unit AND t.state = 'baseline') AS over_at_setup FROM budgets b WHERE b.workspace_id = ?${projectId === undefined ? "" : " AND b.project_id = ?"}`,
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

const COUNTED_SECONDS =
  "CASE WHEN e.state = 'running' THEN (CASE WHEN ? > e.started_at THEN CAST((? - e.started_at) / 1000 AS BIGINT) ELSE 0 END) ELSE e.seconds END";

/**
 * Update a budget's use and move each threshold through its phases. A new threshold is `unseen` until the use is
 * known. Then it is `baseline` if use has already reached it, with no alert, and `armed` if not. An armed threshold
 * is `crossed` when use reaches it, which adds one alert, numbered in the workspace. Each other phase is armed again
 * when use falls below it, and a new period arms every threshold.
 *
 * The budget row holds the estimate and the schedule of its last evaluation: the time zone and the reset. Only a caller
 * that just brought the ledger to the report (`reconciled`) can change them, because the ledger lacks the entries of an
 * earlier start. When that moves the start of the period, every threshold is `unseen` again. An evaluation under another
 * schedule, or of an earlier period, changes nothing.
 *
 * The first statement locks the workspace's settings row, so evaluations of one workspace run one after another and
 * each sees the last committed entries. A time budget sums the entries in the ledger that have started; a money budget
 * takes `spent` from the report. Returns the alerts this call added.
 */
export async function evaluate(
  db: SqlDatabase,
  workspaceId: string,
  budget: Budget,
  config: Config,
  period: Period,
  now: number,
  {
    reconciled = false,
    spent,
  }: { readonly reconciled?: boolean; readonly spent?: Spent } = {},
): Promise<{ readonly id: string; readonly pending: boolean }[]> {
  const key = [workspaceId, budget.projectId, budget.unit];
  const schedule = scheduleOf(budget, config.timeZone);
  const current = `workspace_id = ? AND project_id = ? AND unit = ? AND ((schedule = ? AND period_start <= ?)${reconciled ? " OR schedule IS NULL OR schedule <> ?" : ""})`;
  const currentKey = [
    ...key,
    schedule,
    period.start,
    ...(reconciled ? [schedule] : []),
  ];
  const statements: SqlStatement[] = [
    sql(
      "INSERT INTO config (workspace_id, thresholds, time_zone, evaluated_at) VALUES (?, ?, ?, ?) ON CONFLICT (workspace_id) DO UPDATE SET evaluated_at = excluded.evaluated_at",
      [workspaceId, DEFAULT_THRESHOLDS.join(", "), DEFAULT_TIME_ZONE, now],
    ),
  ];
  if (reconciled)
    statements.push(
      sql(
        "UPDATE thresholds SET period_start = ?, state = 'unseen' WHERE workspace_id = ? AND project_id = ? AND unit = ? AND period_start <> ? AND NOT EXISTS (SELECT 1 FROM budgets b WHERE b.workspace_id = thresholds.workspace_id AND b.project_id = thresholds.project_id AND b.unit = thresholds.unit AND b.schedule = ?)",
        [period.start, ...key, period.start, schedule],
      ),
      sql(
        `UPDATE budgets SET project_name = ?, amount = ?, billable_only = ?, expenses = ?, reset = ?, reset_month = ?, reset_day = ?, reset_hour = ? WHERE ${current}`,
        [
          budget.projectName,
          budget.amount,
          budget.billableOnly ? 1 : 0,
          budget.expenses ? 1 : 0,
          budget.reset,
          budget.resetMonth,
          budget.resetDay,
          budget.resetHour,
          ...currentKey,
        ],
      ),
    );
  statements.push(
    budget.unit === "time"
      ? sql(
          `UPDATE budgets SET schedule = ?, period_start = ?, used = CAST((SELECT COALESCE(SUM(${COUNTED_SECONDS}), 0) FROM entries e WHERE e.workspace_id = budgets.workspace_id AND e.project_id = budgets.project_id AND e.state <> 'deleted' AND e.started_at >= ? AND e.started_at <= ? AND (budgets.billable_only = 0 OR e.billable = 1)) AS BIGINT) WHERE ${current}`,
          [schedule, period.start, now, now, period.start, now, ...currentKey],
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
  const reached = (relation: "<" | ">=") =>
    `EXISTS (SELECT 1 FROM budgets b WHERE b.workspace_id = thresholds.workspace_id AND b.project_id = thresholds.project_id AND b.unit = thresholds.unit AND b.period_start = thresholds.period_start AND b.used * 100 ${relation} b.amount * thresholds.percent)`;
  for (const percent of config.thresholds) {
    const where = [...key, percent];
    statements.push(
      sql(
        "INSERT INTO thresholds (workspace_id, project_id, unit, percent, period_start, state, crossings) SELECT b.workspace_id, b.project_id, b.unit, CAST(? AS INTEGER), b.period_start, 'unseen', 0 FROM budgets b WHERE b.workspace_id = ? AND b.project_id = ? AND b.unit = ? AND b.period_start IS NOT NULL ON CONFLICT (workspace_id, project_id, unit, percent) DO UPDATE SET period_start = excluded.period_start, state = 'armed' WHERE thresholds.period_start <> excluded.period_start",
        [percent, ...key],
      ),
      sql(
        `UPDATE thresholds SET state = 'armed' WHERE workspace_id = ? AND project_id = ? AND unit = ? AND percent = ? AND state <> 'armed' AND ${reached("<")}`,
        where,
      ),
      sql(
        `UPDATE thresholds SET state = 'baseline' WHERE workspace_id = ? AND project_id = ? AND unit = ? AND percent = ? AND state = 'unseen' AND ${reached(">=")}`,
        where,
      ),
      // The alerts keep the count of crossings: a period can come back after a change of the schedule or thresholds.
      sql(
        `UPDATE thresholds SET state = 'crossed', crossings = 1 + (SELECT COALESCE(MAX(a.crossing), 0) FROM alerts a WHERE a.workspace_id = thresholds.workspace_id AND a.project_id = thresholds.project_id AND a.unit = thresholds.unit AND a.period_start = thresholds.period_start AND a.percent = thresholds.percent) WHERE workspace_id = ? AND project_id = ? AND unit = ? AND percent = ? AND state = 'armed' AND ${reached(">=")}`,
        where,
      ),
      sql(
        "INSERT INTO alerts (workspace_id, alert_id, number, project_id, project_name, unit, percent, period_start, crossing, used, budget, currency, raised_at, delivery) SELECT t.workspace_id, CAST(? AS TEXT), (SELECT COALESCE(MAX(a.number), 0) + 1 FROM alerts a WHERE a.workspace_id = t.workspace_id), t.project_id, b.project_name, t.unit, t.percent, t.period_start, t.crossings, b.used, b.amount, b.currency, CAST(? AS BIGINT), (SELECT CASE WHEN c.destination IS NULL THEN 'unsent' ELSE 'pending' END FROM config c WHERE c.workspace_id = t.workspace_id) FROM thresholds t JOIN budgets b ON b.workspace_id = t.workspace_id AND b.project_id = t.project_id AND b.unit = t.unit WHERE t.workspace_id = ? AND t.project_id = ? AND t.unit = ? AND t.percent = ? AND t.state = 'crossed' AND b.used IS NOT NULL ON CONFLICT (workspace_id, project_id, unit, period_start, percent, crossing) DO NOTHING RETURNING alert_id, delivery",
        [crypto.randomUUID(), now, ...where],
      ),
    );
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

/** The most recent alerts of a workspace, newest first. */
export async function alerts(
  db: SqlDatabase,
  workspaceId: string,
  limit = 100,
): Promise<Alert[]> {
  const rows = await db.run(
    sql(
      "SELECT * FROM alerts WHERE workspace_id = ? ORDER BY number DESC LIMIT ?",
      [workspaceId, limit],
    ),
  );
  return rows.map(alertOf);
}

/**
 * The oldest alerts after number `after` whose delivery is open: `pending` goes out when it is due, and `blocked`
 * after an admin corrects the address or saves the settings again.
 */
export async function openAlerts(
  db: SqlDatabase,
  workspaceId: string,
  after: number,
  limit: number,
): Promise<Alert[]> {
  const rows = await db.run(
    sql(
      "SELECT * FROM alerts WHERE workspace_id = ? AND number > ? AND delivery IN ('pending', 'blocked') ORDER BY number LIMIT ?",
      [workspaceId, after, limit],
    ),
  );
  return rows.map(alertOf);
}
