import { randomBytes } from "node:crypto";
import {
  firstRow,
  sql,
  sqlInt,
  sqlOptionalText,
  sqlText,
  type SqlDatabase,
  type SqlRow,
} from "@apet97/clockify-addon-sdk/stores/sql";
import { policy } from "@apet97/clockify115-sdk/behavior";
import type { Refusal } from "./clockify.js";
import type { Summary } from "./summary.js";
import { weekFrom, type Week, type Weekday } from "./weeks.js";

/** The installation that owns the rows. */
export interface Installation {
  readonly workspaceId: string;
  readonly addonId: string;
}

/** The SQL store of the add-on. */
export function database(db: SqlDatabase | undefined): SqlDatabase {
  if (!db) throw new Error("The add-on runs only with its SQL store.");
  return db;
}

/** Where the add-on sends each new report: nowhere, or one URL. */
export type Destination =
  { readonly kind: "none" } | { readonly kind: "url"; readonly url: string };

/** A project that the reports include. */
export interface Project {
  readonly id: string;
  readonly name: string;
}

/** The settings of one installation. No projects means all projects. */
export interface Settings {
  readonly destination: Destination;
  readonly day: Weekday;
  readonly hour: number;
  readonly timeZone: string;
  readonly projects: readonly Project[];
}

/** The settings and the signing secret of one installation. */
export interface Saved extends Settings {
  readonly secret: string;
}

const OF_INSTALLATION = "workspace_id = ? AND addon_id = ?";
const ids = ({ workspaceId, addonId }: Installation) => [workspaceId, addonId];
const SECRET_BYTES = 32;

/** The saved settings of an installation, or undefined before the first save. */
export async function readSettings(
  db: SqlDatabase,
  installation: Installation,
): Promise<Saved | undefined> {
  const row = await firstRow(
    db,
    sql(
      `SELECT destination, secret, send_day, send_hour, time_zone, projects FROM report_settings WHERE ${OF_INSTALLATION}`,
      ids(installation),
    ),
  );
  if (!row) return undefined;
  const url = sqlOptionalText(row.destination, "destination");
  return {
    destination: url === undefined ? { kind: "none" } : { kind: "url", url },
    secret: sqlText(row.secret, "secret"),
    day: sqlText(row.send_day, "send_day") as Weekday,
    hour: sqlInt(row.send_hour, "send_hour"),
    timeZone: sqlText(row.time_zone, "time_zone"),
    projects: JSON.parse(sqlText(row.projects, "projects")) as Project[],
  };
}

/** Save the settings. The first save makes the signing secret, and later saves keep it. */
export async function saveSettings(
  db: SqlDatabase,
  installation: Installation,
  settings: Settings,
): Promise<void> {
  await db.run(
    sql(
      "INSERT INTO report_settings (workspace_id, addon_id, destination, secret, send_day, send_hour, time_zone, projects) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (workspace_id, addon_id) DO UPDATE SET destination = excluded.destination, send_day = excluded.send_day, send_hour = excluded.send_hour, time_zone = excluded.time_zone, projects = excluded.projects",
      [
        ...ids(installation),
        settings.destination.kind === "url" ? settings.destination.url : null,
        randomBytes(SECRET_BYTES).toString("base64url"),
        settings.day,
        settings.hour,
        settings.timeZone,
        JSON.stringify(settings.projects),
      ],
    ),
  );
}

/**
 * The delivery of a ready report. `none` has no URL. `waiting` waits for its first send. `unconfirmed` has a send
 * without a recorded answer: the send runs, or its process stopped. `retrying` waits for the next send after a
 * problem. `delivered` and `failed` are final.
 */
export type Delivery =
  | { readonly status: "none" }
  | { readonly status: "waiting" }
  | { readonly status: "unconfirmed"; readonly sends: number }
  | {
      readonly status: "retrying";
      readonly sends: number;
      readonly problem: string;
    }
  | { readonly status: "delivered"; readonly sends: number }
  | {
      readonly status: "failed";
      readonly sends: number;
      readonly problem: string;
    };

/** The most attempts to build the report of one week. After a failure that can pass, each hourly run tries again. */
export const MAX_BUILD_ATTEMPTS = policy.addon.weeklyBuildAttempts;

/** What the add-on got for one week: a report, a refusal from Clockify, or a failure that a later run can fix. */
export type Outcome =
  | {
      readonly status: "ready";
      readonly summary: Summary;
      readonly delivery: Delivery;
    }
  | { readonly status: "forbidden"; readonly refusal: Refusal }
  | {
      readonly status: "failed";
      readonly problem: string;
      readonly attempts: number;
    };

/** One stored week and what the add-on got for it. */
export interface Report {
  readonly week: Week;
  readonly outcome: Outcome;
}

function delivery(row: SqlRow): Delivery {
  const sends = sqlInt(row.sends, "sends");
  const problem = sqlOptionalText(row.delivery_problem, "delivery_problem");
  switch (sqlText(row.delivery, "delivery") as SendState["delivery"]) {
    case "none":
      return { status: "none" };
    case "pending":
      if (sends === 0) return { status: "waiting" };
      return problem === undefined
        ? { status: "unconfirmed", sends }
        : { status: "retrying", sends, problem };
    case "delivered":
      return { status: "delivered", sends };
    case "failed":
      return {
        status: "failed",
        sends,
        problem: sqlText(row.delivery_problem, "delivery_problem"),
      };
  }
}

function outcome(row: SqlRow): Outcome {
  switch (sqlText(row.status, "status") as Outcome["status"]) {
    case "ready":
      return {
        status: "ready",
        summary: JSON.parse(sqlText(row.summary, "summary")) as Summary,
        delivery: delivery(row),
      };
    case "forbidden":
      return {
        status: "forbidden",
        refusal: sqlText(row.refusal, "refusal") as Refusal,
      };
    case "failed":
      return {
        status: "failed",
        problem: sqlText(row.problem, "problem"),
        attempts: sqlInt(row.attempts, "attempts"),
      };
  }
}

/** How many weeks are stored. */
export async function reportCount(
  db: SqlDatabase,
  installation: Installation,
): Promise<number> {
  const [row] = await db.run(
    sql(
      `SELECT COUNT(*) AS n FROM weekly_reports WHERE ${OF_INSTALLATION}`,
      ids(installation),
    ),
  );
  return sqlInt(row?.n, "n");
}

/** The newest stored weeks, newest first. */
export async function reports(
  db: SqlDatabase,
  installation: Installation,
  limit: number,
): Promise<Report[]> {
  const rows = await db.run(
    sql(
      `SELECT * FROM weekly_reports WHERE ${OF_INSTALLATION} ORDER BY first_day DESC LIMIT ?`,
      [...ids(installation), limit],
    ),
  );
  return rows.map((row) => ({
    week: weekFrom(
      sqlText(row.first_day, "first_day"),
      sqlText(row.time_zone, "time_zone"),
    ),
    outcome: outcome(row),
  }));
}

/** The result of one build. The store counts the attempts of a failed build. */
export type Built =
  | {
      readonly status: "ready";
      readonly summary: Summary;
      readonly delivery: "none" | "pending";
    }
  | { readonly status: "forbidden"; readonly refusal: Refusal }
  | { readonly status: "failed"; readonly problem: string };

/** Store the result of a build for its week. It replaces only a failed result. True when this call stored it. */
export async function storeBuild(
  db: SqlDatabase,
  installation: Installation,
  week: Week,
  reportId: string,
  built: Built,
): Promise<boolean> {
  const rows = await db.run(
    sql(
      "INSERT INTO weekly_reports (workspace_id, addon_id, first_day, time_zone, report_id, status, attempts, summary, refusal, problem, delivery, sends, delivery_problem) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, 0, NULL) ON CONFLICT (workspace_id, addon_id, first_day) DO UPDATE SET status = excluded.status, attempts = weekly_reports.attempts + 1, summary = excluded.summary, refusal = excluded.refusal, problem = excluded.problem, delivery = excluded.delivery WHERE weekly_reports.status = 'failed' RETURNING first_day",
      [
        ...ids(installation),
        week.firstDay,
        week.timeZone,
        reportId,
        built.status,
        built.status === "ready" ? JSON.stringify(built.summary) : null,
        built.status === "forbidden" ? built.refusal : null,
        built.status === "failed" ? built.problem : null,
        built.status === "ready" ? built.delivery : "none",
      ],
    ),
  );
  return rows.length > 0;
}

/** A ready report that waits for a send. */
export interface Unsent {
  readonly firstDay: string;
  readonly reportId: string;
  readonly summary: Summary;
  readonly sends: number;
}

/** The oldest reports that wait for a send. */
export async function unsent(
  db: SqlDatabase,
  installation: Installation,
  limit: number,
): Promise<Unsent[]> {
  const rows = await db.run(
    sql(
      `SELECT first_day, report_id, summary, sends FROM weekly_reports WHERE ${OF_INSTALLATION} AND status = 'ready' AND delivery = 'pending' ORDER BY first_day LIMIT ?`,
      [...ids(installation), limit],
    ),
  );
  return rows.map((row) => ({
    firstDay: sqlText(row.first_day, "first_day"),
    reportId: sqlText(row.report_id, "report_id"),
    summary: JSON.parse(sqlText(row.summary, "summary")) as Summary,
    sends: sqlInt(row.sends, "sends"),
  }));
}

const OF_SEND = `${OF_INSTALLATION} AND first_day = ? AND delivery = 'pending' AND sends = ?`;

/** Count a send before it starts. False when another run changed the delivery first. */
export async function countSend(
  db: SqlDatabase,
  installation: Installation,
  report: Unsent,
): Promise<boolean> {
  const rows = await db.run(
    sql(
      `UPDATE weekly_reports SET sends = sends + 1 WHERE ${OF_SEND} RETURNING sends`,
      [...ids(installation), report.firstDay, report.sends],
    ),
  );
  return rows.length > 0;
}

/** The state of a delivery after a send, or after the URL was removed. */
export type SendState =
  | { readonly delivery: "none" | "delivered" }
  | { readonly delivery: "pending" | "failed"; readonly problem: string };

/** Record the state of a delivery after `sends` sends. */
export async function recordSend(
  db: SqlDatabase,
  installation: Installation,
  firstDay: string,
  sends: number,
  state: SendState,
): Promise<void> {
  await db.run(
    sql(
      `UPDATE weekly_reports SET delivery = ?, delivery_problem = ? WHERE ${OF_SEND}`,
      [
        state.delivery,
        "problem" in state ? state.problem : null,
        ...ids(installation),
        firstDay,
        sends,
      ],
    ),
  );
}

/** Delete the stored weeks after the newest `keep` weeks. */
export async function trim(
  db: SqlDatabase,
  installation: Installation,
  keep: number,
): Promise<void> {
  await db.run(
    sql(
      `DELETE FROM weekly_reports WHERE ${OF_INSTALLATION} AND first_day < (SELECT first_day FROM weekly_reports WHERE ${OF_INSTALLATION} ORDER BY first_day DESC LIMIT 1 OFFSET ?)`,
      [...ids(installation), ...ids(installation), keep - 1],
    ),
  );
}
