import {
  sql,
  sqlInt,
  sqlText,
  type SqlDatabase,
  type SqlRow,
  type SqlStatement,
} from "@apet97/clockify-addon-sdk/stores/sql";
import {
  isHandMade,
  permission,
  wantedRate,
  type ClientRate,
  type Field,
  type Sent,
} from "./rules.js";

export function database(db: SqlDatabase | undefined): SqlDatabase {
  if (!db) throw new Error("This add-on needs its SQL store.");
  return db;
}

/** What the add-on last read about a project. `movedAt` is when the project left a client, 0 for never. */
export interface KnownProject {
  readonly name: string;
  readonly clientId: string;
  readonly archived: boolean;
  readonly movedAt: number;
}

export interface StoredField extends Field {
  /** The currency of the client for which the add-on saw the rate. */
  readonly currency: string;
  readonly allowed: string | null;
}

/** Why a rate is not where it belongs: a user group, a refusal of Clockify, or no answer. */
export type Reason = "group" | "refused" | "unanswered";

/** What the add-on keeps about one project. */
export interface Kept {
  known?: KnownProject;
  readonly fields: Map<string, StoredField>;
  readonly sent: Map<string, Sent>;
  /** The open requests that make a person a member. */
  readonly joins: Map<string, Sent>;
  readonly gaps: Map<string, Reason>;
}

const nothing = (): Kept => ({
  fields: new Map(),
  sent: new Map(),
  joins: new Map(),
  gaps: new Map(),
});

export async function clientRates(
  db: SqlDatabase,
  workspaceId: string,
): Promise<ClientRate[]> {
  const rows = await db.run(
    sql(
      "SELECT client_id, user_id, amount, since_at FROM client_rates WHERE workspace_id = ?",
      [workspaceId],
    ),
  );
  return rows.map((row) => ({
    clientId: sqlText(row.client_id, "client_id"),
    userId: sqlText(row.user_id, "user_id"),
    amount: sqlInt(row.amount, "amount"),
    since: sqlInt(row.since_at, "since_at"),
  }));
}

const fieldOf = (row: SqlRow): StoredField => ({
  owner: sqlText(row.owner, "owner") as Field["owner"],
  amount: sqlInt(row.amount, "amount"),
  since: row.since_at === null ? null : sqlInt(row.since_at, "since_at"),
  currency: sqlText(row.currency, "currency"),
  allowed: row.allowed === null ? null : sqlText(row.allowed, "allowed"),
});

/** What the add-on keeps about each project, or about one. */
export async function keptProjects(
  db: SqlDatabase,
  workspaceId: string,
  projectId?: string,
): Promise<Map<string, Kept>> {
  const kept = new Map<string, Kept>();
  const read = async (
    text: string,
    keep: (project: Kept, row: SqlRow) => void,
  ) => {
    const rows = await db.run(
      projectId === undefined
        ? sql(text, [workspaceId])
        : sql(`${text} AND project_id = ?`, [workspaceId, projectId]),
    );
    for (const row of rows) {
      const id = sqlText(row.project_id, "project_id");
      if (!kept.has(id)) kept.set(id, nothing());
      keep(kept.get(id)!, row);
    }
  };
  const user = (row: SqlRow) => sqlText(row.user_id, "user_id");
  await read(
    "SELECT project_id, name, client_id, archived, moved_at FROM known_projects WHERE workspace_id = ?",
    (project, row) =>
      (project.known = {
        name: sqlText(row.name, "name"),
        clientId: sqlText(row.client_id, "client_id"),
        archived: sqlInt(row.archived, "archived") === 1,
        movedAt: sqlInt(row.moved_at, "moved_at"),
      }),
  );
  await read(
    "SELECT project_id, user_id, owner, amount, currency, since_at, allowed FROM fields WHERE workspace_id = ?",
    ({ fields }, row) => fields.set(user(row), fieldOf(row)),
  );
  await read(
    "SELECT project_id, user_id, change_id, sent_at, new_amount, since_at, joined FROM changes WHERE done = 0 AND workspace_id = ?",
    ({ sent, joins }, row) =>
      (row.joined === 1 ? joins : sent).set(user(row), {
        id: sqlText(row.change_id, "change_id"),
        at: sqlInt(row.sent_at, "sent_at"),
        amount: sqlInt(row.new_amount, "new_amount"),
        since: sqlInt(row.since_at, "since_at"),
      }),
  );
  await read(
    "SELECT project_id, user_id, reason FROM gaps WHERE workspace_id = ?",
    ({ gaps }, row) =>
      gaps.set(user(row), sqlText(row.reason, "reason") as Reason),
  );
  return kept;
}

export async function keptProject(
  db: SqlDatabase,
  workspaceId: string,
  projectId: string,
): Promise<Kept> {
  const kept = await keptProjects(db, workspaceId, projectId);
  return kept.get(projectId) ?? nothing();
}

export const saveKnown = (
  workspaceId: string,
  projectId: string,
  { name, clientId, archived, movedAt }: KnownProject,
): SqlStatement =>
  sql(
    "INSERT INTO known_projects (workspace_id, project_id, name, client_id, archived, moved_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (workspace_id, project_id) DO UPDATE SET name = excluded.name, client_id = excluded.client_id, archived = excluded.archived, moved_at = excluded.moved_at",
    [workspaceId, projectId, name, clientId, archived ? 1 : 0, movedAt],
  );

/** Keep whose rate stands in a place. A permission stays, because an admin can give one while a run works. */
export const saveField = (
  workspaceId: string,
  projectId: string,
  userId: string,
  field: Field | undefined,
  currency: string,
): SqlStatement =>
  field
    ? sql(
        "INSERT INTO fields (workspace_id, project_id, user_id, owner, amount, currency, since_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (workspace_id, project_id, user_id) DO UPDATE SET owner = excluded.owner, amount = excluded.amount, currency = excluded.currency, since_at = excluded.since_at",
        [
          workspaceId,
          projectId,
          userId,
          field.owner,
          field.amount,
          currency,
          field.since,
        ],
      )
    : sql(
        "DELETE FROM fields WHERE workspace_id = ? AND project_id = ? AND user_id = ?",
        [workspaceId, projectId, userId],
      );

export const dropPermission = (
  workspaceId: string,
  projectId: string,
  userId: string,
  allowed: string,
): SqlStatement =>
  sql(
    "UPDATE fields SET allowed = NULL WHERE workspace_id = ? AND project_id = ? AND user_id = ? AND allowed = ?",
    [workspaceId, projectId, userId, allowed],
  );

export const changeArrived = (workspaceId: string, id: string): SqlStatement =>
  sql("UPDATE changes SET done = 1 WHERE workspace_id = ? AND change_id = ?", [
    workspaceId,
    id,
  ]);

export const dropChange = (workspaceId: string, id: string): SqlStatement =>
  sql(
    "DELETE FROM changes WHERE workspace_id = ? AND change_id = ? AND done = 0",
    [workspaceId, id],
  );

/** Note a write before it goes out. It takes the place of an open one of the same kind. */
export function noteChange(
  workspaceId: string,
  project: { readonly id: string; readonly name: string },
  userId: string,
  change: Sent & {
    readonly before: number;
    readonly beforeCurrency: string;
    readonly currency: string;
    readonly joins: boolean;
  },
): SqlStatement[] {
  const joins = change.joins ? 1 : 0;
  return [
    sql(
      "DELETE FROM changes WHERE workspace_id = ? AND project_id = ? AND user_id = ? AND joined = ? AND done = 0",
      [workspaceId, project.id, userId, joins],
    ),
    sql(
      "INSERT INTO changes (workspace_id, change_id, sent_at, project_id, project_name, user_id, old_amount, old_currency, new_amount, new_currency, since_at, joined, done) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)",
      [
        workspaceId,
        change.id,
        change.at,
        project.id,
        project.name,
        userId,
        change.before,
        change.beforeCurrency,
        change.amount,
        change.currency,
        change.since,
        joins,
      ],
    ),
  ];
}

export function saveGaps(
  workspaceId: string,
  projectId: string,
  name: string,
  gaps: ReadonlyMap<string, Reason>,
): SqlStatement[] {
  return [
    sql("DELETE FROM gaps WHERE workspace_id = ? AND project_id = ?", [
      workspaceId,
      projectId,
    ]),
    ...[...gaps].map(([userId, reason]) =>
      sql(
        "INSERT INTO gaps (workspace_id, project_id, user_id, project_name, reason) VALUES (?, ?, ?, ?, ?)",
        [workspaceId, projectId, userId, name, reason],
      ),
    ),
  ];
}

/** Forget a deleted project. The log keeps what the add-on wrote there. */
export const forgetProject = (
  workspaceId: string,
  projectId: string,
): SqlStatement[] => [
  ...["known_projects", "fields", "gaps"].map((name) =>
    sql(`DELETE FROM ${name} WHERE workspace_id = ? AND project_id = ?`, [
      workspaceId,
      projectId,
    ]),
  ),
  sql(
    "DELETE FROM changes WHERE workspace_id = ? AND project_id = ? AND done = 0",
    [workspaceId, projectId],
  ),
];

/** A rate that the add-on did not set, beside the client's rate. */
export interface HandMade {
  readonly projectId: string;
  readonly projectName: string;
  readonly clientId: string;
  readonly userId: string;
  /** It stood there when the add-on compared the projects for the first time, so nobody knows who set it. */
  readonly found: boolean;
  readonly amount: number;
  readonly clientAmount: number;
  /** Whether the client's rate is the one for everybody, although the rate on the project is a person's own. */
  readonly shared: boolean;
  readonly permission: string;
  readonly allowed: boolean;
}

/** Every rate about which an admin must decide, by project and person. */
export async function handMade(
  db: SqlDatabase,
  workspaceId: string,
): Promise<HandMade[]> {
  const rates = await clientRates(db, workspaceId);
  const rows = await db.run(
    sql(
      "SELECT f.project_id, f.user_id, f.owner, f.amount, f.currency, f.since_at, f.allowed, p.name, p.client_id FROM fields f JOIN known_projects p ON p.workspace_id = f.workspace_id AND p.project_id = f.project_id WHERE f.workspace_id = ? AND f.owner <> 'addon' AND p.archived = 0 ORDER BY p.name, f.project_id, f.user_id",
      [workspaceId],
    ),
  );
  return rows.flatMap((row) => {
    const field = fieldOf(row);
    const clientId = sqlText(row.client_id, "client_id");
    const userId = sqlText(row.user_id, "user_id");
    const wanted = wantedRate(
      rates.filter((rate) => rate.clientId === clientId),
      userId,
      0,
      0,
    );
    if (!isHandMade(field, wanted)) return [];
    const allows = permission(clientId, field.amount, wanted);
    return [
      {
        projectId: sqlText(row.project_id, "project_id"),
        projectName: sqlText(row.name, "name"),
        clientId,
        userId,
        found: field.owner === "found",
        amount: field.amount,
        clientAmount: wanted.clientAmount,
        shared: userId !== "" && !wanted.amount,
        permission: allows,
        allowed: field.allowed === allows,
      },
    ];
  });
}

/** Name exactly the listed rates, so that a press on an old page allows nothing that the page did not show. */
export async function choiceOf(rows: readonly HandMade[]): Promise<string> {
  const text = JSON.stringify(
    rows.map((row) => [row.projectId, row.userId, row.permission]),
  );
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

/** Count a wish for a run. A run that is open reads the count at its end and works once more. */
export async function askForRun(db: SqlDatabase, workspaceId: string) {
  await db.run(
    sql(
      "INSERT INTO runs (workspace_id, asked, complete) VALUES (?, 1, 0) ON CONFLICT (workspace_id) DO UPDATE SET asked = runs.asked + 1",
      [workspaceId],
    ),
  );
}

export async function lastRun(db: SqlDatabase, workspaceId: string) {
  const [row] = await db.run(
    sql(
      "SELECT asked, ended_at, complete, compared FROM runs WHERE workspace_id = ?",
      [workspaceId],
    ),
  );
  return {
    asked: row ? sqlInt(row.asked, "asked") : 0,
    endedAt:
      row && row.ended_at !== null
        ? sqlInt(row.ended_at, "ended_at")
        : undefined,
    complete: row?.complete === 1,
    /** Whether the add-on has compared the projects before, also when there was none. */
    compared: row?.compared === 1,
  };
}

/** The first comparison is over: a rate that appears on a project from now on is one that a person set. */
export const markCompared = (workspaceId: string): SqlStatement =>
  sql(
    "INSERT INTO runs (workspace_id, asked, complete, compared) VALUES (?, 0, 0, 1) ON CONFLICT (workspace_id) DO UPDATE SET compared = 1",
    [workspaceId],
  );

export const saveRun = (
  workspaceId: string,
  endedAt: number,
  complete: boolean,
): SqlStatement =>
  sql(
    "INSERT INTO runs (workspace_id, asked, ended_at, complete) VALUES (?, 0, ?, ?) ON CONFLICT (workspace_id) DO UPDATE SET ended_at = excluded.ended_at, complete = excluded.complete",
    [workspaceId, endedAt, complete ? 1 : 0],
  );
