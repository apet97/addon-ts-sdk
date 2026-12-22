import type { TypedOutsideService } from "@apet97/clockify-addon-sdk/define";
import {
  sql,
  sqlInt,
  sqlOptionalText,
  sqlText,
  type SqlDatabase,
} from "@apet97/clockify-addon-sdk/stores/sql";
import { postSigned } from "./signed-post.js";

export const ID_HEADER = "x-alert-id";
export const SIGNATURE_HEADER = "x-alert-signature";

export type Delivery =
  "pending" | "delivered" | "refused" | "uncertain" | "unsent";

export interface Alert {
  readonly id: string;
  readonly projectId: string;
  readonly projectName: string;
  readonly percent: number;
  /** The month, as YYYY-MM. */
  readonly period: string;
  readonly usedMs: number;
  readonly limitMs: number;
  readonly raisedAt: number;
  readonly delivery: Delivery;
  readonly reason?: string;
}

/** The store of an installation. The spec declares a SQL store, so the runtime always supplies one. */
export function database(db: SqlDatabase | undefined): SqlDatabase {
  if (!db) throw new Error("The add-on runs only with its SQL store.");
  return db;
}

/** Add an alert, unless this threshold already has one for the project and the month. */
export const raise = (workspaceId: string, alert: Alert) =>
  sql(
    "INSERT INTO alerts (workspace_id, alert_id, project_id, project_name, percent, period, used_ms, limit_ms, raised_at, delivery) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (workspace_id, project_id, period, percent) DO NOTHING RETURNING alert_id",
    [
      workspaceId,
      alert.id,
      alert.projectId,
      alert.projectName,
      alert.percent,
      alert.period,
      alert.usedMs,
      alert.limitMs,
      alert.raisedAt,
      alert.delivery,
    ],
  );

export const settle = (
  workspaceId: string,
  id: string,
  delivery: Delivery,
  reason: string | null,
) =>
  sql(
    "UPDATE alerts SET delivery = ?, reason = ? WHERE workspace_id = ? AND alert_id = ? AND delivery = 'pending'",
    [delivery, reason, workspaceId, id],
  );

/** How many alerts the workspace has. */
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

/** The newest alerts, or the oldest ones that wait to be sent. */
export async function alerts(
  db: SqlDatabase,
  workspaceId: string,
  { pending = false, limit = 100 } = {},
): Promise<Alert[]> {
  const rows = await db.run(
    sql(
      `SELECT * FROM alerts WHERE workspace_id = ? ${pending ? "AND delivery = 'pending' ORDER BY raised_at, alert_id" : "ORDER BY raised_at DESC, alert_id"} LIMIT ?`,
      [workspaceId, limit],
    ),
  );
  return rows.map((row) => {
    const reason = sqlOptionalText(row.reason, "reason");
    return {
      id: sqlText(row.alert_id, "alert_id"),
      projectId: sqlText(row.project_id, "project_id"),
      projectName: sqlText(row.project_name, "project_name"),
      percent: sqlInt(row.percent, "percent"),
      period: sqlText(row.period, "period"),
      usedMs: sqlInt(row.used_ms, "used_ms"),
      limitMs: sqlInt(row.limit_ms, "limit_ms"),
      raisedAt: sqlInt(row.raised_at, "raised_at"),
      delivery: sqlText(row.delivery, "delivery") as Delivery,
      ...(reason !== undefined && { reason }),
    };
  });
}

/** Send one alert. The receiver gets the hours as numbers. */
export const send = (
  service: TypedOutsideService,
  url: string,
  secret: string,
  alert: Alert,
) =>
  postSigned(service, {
    url,
    secret,
    id: alert.id,
    idHeader: ID_HEADER,
    signatureHeader: SIGNATURE_HEADER,
    content: {
      id: alert.id,
      project: { id: alert.projectId, name: alert.projectName },
      threshold: alert.percent,
      month: alert.period,
      hours: alert.usedMs / 3_600_000,
      limitHours: alert.limitMs / 3_600_000,
    },
  });
