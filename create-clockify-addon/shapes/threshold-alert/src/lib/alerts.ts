import type {
  DeliveryMessage,
  DeliveryResult,
} from "@apet97/clockify-addon-sdk/define";
import {
  sql,
  sqlInt,
  sqlOptionalText,
  sqlText,
  type SqlDatabase,
} from "@apet97/clockify-addon-sdk/stores/sql";

/** A threshold that the hours of a project have reached in a month. */
export interface Crossing {
  readonly projectId: string;
  readonly projectName: string;
  readonly percent: number;
  /** The month, as YYYY-MM. */
  readonly period: string;
  readonly usedMs: number;
  readonly limitMs: number;
  readonly raisedAt: number;
}

export interface Alert extends Crossing {
  readonly id: string;
  /** Where its message stands. `unsent`: there was no address. */
  readonly delivery: DeliveryResult["status"] | "unsent";
  readonly reason?: string;
}

/** The store of an installation. The spec declares a SQL store, so the runtime always supplies one. */
export function database(db: SqlDatabase | undefined): SqlDatabase {
  if (!db) throw new Error("The add-on runs only with its SQL store.");
  return db;
}

/** Add an alert, unless this threshold already has one for the project and the month. */
export const raise = (workspaceId: string, crossing: Crossing) =>
  sql(
    "INSERT INTO alerts (workspace_id, alert_id, project_id, project_name, percent, period, used_ms, limit_ms, raised_at, delivery) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'waiting') ON CONFLICT (workspace_id, project_id, period, percent) DO NOTHING",
    [
      workspaceId,
      crypto.randomUUID(),
      crossing.projectId,
      crossing.projectName,
      crossing.percent,
      crossing.period,
      crossing.usedMs,
      crossing.limitMs,
      crossing.raisedAt,
    ],
  );

/** Note where the message of an alert stands. */
export const settle = (
  workspaceId: string,
  id: string,
  { status, reason }: { status: Alert["delivery"]; reason?: string },
) =>
  sql(
    "UPDATE alerts SET delivery = ?, reason = ? WHERE workspace_id = ? AND alert_id = ?",
    [status, reason ?? null, workspaceId, id],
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

/** The 100 newest alerts, or every alert whose message waits, oldest first. Alerts of one check have a fixed order too. */
export async function alerts(
  db: SqlDatabase,
  workspaceId: string,
  { waiting = false } = {},
): Promise<Alert[]> {
  const rows = await db.run(
    sql(
      `SELECT * FROM alerts WHERE workspace_id = ? ${waiting ? "AND delivery = 'waiting' ORDER BY raised_at, period, project_id, percent" : "ORDER BY raised_at DESC, period DESC, project_id, percent DESC LIMIT 100"}`,
      [workspaceId],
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
      delivery: sqlText(row.delivery, "delivery") as Alert["delivery"],
      ...(reason !== undefined && { reason }),
    };
  });
}

/** The message of an alert. The receiver gets the hours as numbers. */
export const alertMessage = (
  alert: Alert,
  destination: string,
  secret: string,
): DeliveryMessage => ({
  id: alert.id,
  to: destination,
  sign: { header: "x-alert-signature", secret },
  body: {
    id: alert.id,
    project: { id: alert.projectId, name: alert.projectName },
    threshold: alert.percent,
    month: alert.period,
    hours: alert.usedMs / 3_600_000,
    limitHours: alert.limitMs / 3_600_000,
  },
});
