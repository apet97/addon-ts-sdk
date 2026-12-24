import {
  sql,
  sqlOptionalText,
  sqlText,
  type SqlDatabase,
} from "@apet97/clockify-addon-sdk/stores/sql";

/** The person whose rows these are. Each query names them, so nobody reads the rows of another person. */
export interface Owner {
  readonly db: SqlDatabase;
  readonly workspaceId: string;
  readonly userId: string;
}

export function ownerOf(ctx: {
  readonly db: SqlDatabase | undefined;
  readonly workspaceId: string;
  readonly userId: string;
}): Owner {
  if (!ctx.db) throw new Error("The add-on needs its database.");
  return { db: ctx.db, workspaceId: ctx.workspaceId, userId: ctx.userId };
}

/** The name of the person's secret. */
export const addressOf = (userId: string) => `calendar:${userId}`;

export interface Rule {
  readonly keyword: string;
  readonly projectId: string;
  readonly task?: { readonly id: string; readonly name: string };
  readonly tagIds: readonly string[];
}

export async function readRules({
  db,
  workspaceId,
  userId,
}: Owner): Promise<Rule[]> {
  const rows = await db.run(
    sql(
      "SELECT keyword, project_id, task_id, task_name, tag_ids FROM calendar_rules WHERE workspace_id = ? AND user_id = ? ORDER BY keyword",
      [workspaceId, userId],
    ),
  );
  return rows.map((row) => {
    const id = sqlOptionalText(row.task_id, "task_id");
    return {
      keyword: sqlText(row.keyword, "keyword"),
      projectId: sqlText(row.project_id, "project_id"),
      ...(id !== undefined && {
        task: { id, name: sqlOptionalText(row.task_name, "task_name") ?? id },
      }),
      tagIds: JSON.parse(sqlText(row.tag_ids, "tag_ids")) as string[],
    };
  });
}

/** Save a rule. A rule with the same keyword is replaced. */
export async function saveRule(
  { db, workspaceId, userId }: Owner,
  { keyword, projectId, task, tagIds }: Rule,
) {
  await db.run(
    sql(
      "INSERT INTO calendar_rules (workspace_id, user_id, keyword, project_id, task_id, task_name, tag_ids) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (workspace_id, user_id, keyword) DO UPDATE SET project_id = excluded.project_id, task_id = excluded.task_id, task_name = excluded.task_name, tag_ids = excluded.tag_ids",
      [
        workspaceId,
        userId,
        keyword,
        projectId,
        task?.id ?? null,
        task?.name ?? null,
        JSON.stringify(tagIds),
      ],
    ),
  );
}

/** Remove a rule. Returns whether there was one. */
export async function removeRule(
  { db, workspaceId, userId }: Owner,
  keyword: string,
) {
  const removed = await db.run(
    sql(
      "DELETE FROM calendar_rules WHERE workspace_id = ? AND user_id = ? AND keyword = ? RETURNING keyword",
      [workspaceId, userId, keyword],
    ),
  );
  return removed.length > 0;
}

/** How long a person works on which days, from their member profile. */
export interface Workday {
  readonly capacity: number;
  readonly days: readonly string[];
}

/** The working day of the person, or undefined until the job has read it. */
export async function readWorkday({
  db,
  workspaceId,
  userId,
}: Owner): Promise<Workday | undefined> {
  const [row] = await db.run(
    sql(
      "SELECT capacity_ms, working_days FROM calendar_people WHERE workspace_id = ? AND user_id = ? AND working_days IS NOT NULL",
      [workspaceId, userId],
    ),
  );
  return (
    row && {
      capacity: Number(row.capacity_ms),
      days: JSON.parse(sqlText(row.working_days, "working_days")) as string[],
    }
  );
}

/** The person has a calendar, so the job reads their working day. */
export async function addPerson({ db, workspaceId, userId }: Owner) {
  await db.run(
    sql(
      "INSERT INTO calendar_people (workspace_id, user_id) VALUES (?, ?) ON CONFLICT DO NOTHING",
      [workspaceId, userId],
    ),
  );
}

export async function removePerson({ db, workspaceId, userId }: Owner) {
  await db.run(
    sql("DELETE FROM calendar_people WHERE workspace_id = ? AND user_id = ?", [
      workspaceId,
      userId,
    ]),
  );
}

/** Where a piece is: which event, and which day. */
export interface Place {
  readonly occurrence: string;
  readonly day: string;
}
/** What an entry was made from: its place, and a hash of what the add-on wrote. */
export interface Written extends Place {
  readonly written: string;
}
/**
 * creating: the add-on sends the entry now. unsure: Clockify did not say whether it made the entry. written: the entry
 * is `entryId`. out: the person left the event out, and `written` is empty. Or they had an equal entry of their own, and
 * `written` is its hash.
 */
export type State = "creating" | "unsure" | "written" | "out";
export interface Row extends Written {
  readonly state: State;
  readonly entryId?: string;
  /** The calendar that the entry came from. */
  readonly origin?: string;
  /** The change that was sent last. When its answer was lost, the entry shows whether Clockify made it. */
  readonly next?: Written;
  readonly changedAt: number;
}

/** An accept that sends an entry has an answer long before this. After it, nobody knows what became of the entry. */
const SENDING_MS = 2 * 60_000;
export const isSending = (
  { state, changedAt }: Pick<Row, "state" | "changedAt">,
  now: number,
) => state === "creating" && now - changedAt < SENDING_MS;

export async function readRows({
  db,
  workspaceId,
  userId,
}: Owner): Promise<Row[]> {
  const rows = await db.run(
    sql(
      "SELECT occurrence, piece_day, state, entry_id, origin, written, next, changed_at FROM calendar_pieces WHERE workspace_id = ? AND user_id = ? ORDER BY piece_day, occurrence",
      [workspaceId, userId],
    ),
  );
  return rows.map((row) => {
    const entryId = sqlOptionalText(row.entry_id, "entry_id");
    const origin = sqlOptionalText(row.origin, "origin");
    const next = sqlOptionalText(row.next, "next");
    return {
      occurrence: sqlText(row.occurrence, "occurrence"),
      day: sqlText(row.piece_day, "piece_day"),
      state: sqlText(row.state, "state") as State,
      written: sqlText(row.written, "written"),
      changedAt: Number(row.changed_at),
      ...(entryId !== undefined && { entryId }),
      ...(origin !== undefined && { origin }),
      ...(next !== undefined && { next: JSON.parse(next) as Written }),
    };
  });
}

/** Add a row, unless the piece has one. Returns whether it was added: of two accepts at a time, one creates the entry. */
export async function addRow(
  { db, workspaceId, userId }: Owner,
  row: Omit<Row, "entryId" | "next">,
) {
  const added = await db.run(
    sql(
      "INSERT INTO calendar_pieces (workspace_id, user_id, occurrence, piece_day, state, origin, written, changed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING RETURNING state",
      [
        workspaceId,
        userId,
        row.occurrence,
        row.day,
        row.state,
        row.origin ?? null,
        row.written,
        row.changedAt,
      ],
    ),
  );
  return added.length > 0;
}

/** Say what became of a row that was added for a create. */
export async function settleRow(
  { db, workspaceId, userId }: Owner,
  { occurrence, day }: Place,
  state: State,
  entryId?: string,
) {
  await db.run(
    sql(
      "UPDATE calendar_pieces SET state = ?, entry_id = ? WHERE workspace_id = ? AND user_id = ? AND occurrence = ? AND piece_day = ?",
      [state, entryId ?? null, workspaceId, userId, occurrence, day],
    ),
  );
}

/** The event of this entry is in another calendar of the person now. */
export async function adopt(
  { db, workspaceId, userId }: Owner,
  entryId: string,
  origin: string,
) {
  await db.run(
    sql(
      "UPDATE calendar_pieces SET origin = ? WHERE workspace_id = ? AND user_id = ? AND entry_id = ?",
      [origin, workspaceId, userId, entryId],
    ),
  );
}

/** Note the change that is about to be sent. */
export async function announce(
  { db, workspaceId, userId }: Owner,
  entryId: string,
  next: Written,
) {
  await db.run(
    sql(
      "UPDATE calendar_pieces SET next = ? WHERE workspace_id = ? AND user_id = ? AND entry_id = ?",
      [JSON.stringify(next), workspaceId, userId, entryId],
    ),
  );
}

/** Clockify has the change: the row follows its entry to the new event, day and content. */
export async function follow(
  { db, workspaceId, userId }: Owner,
  entryId: string,
  { occurrence, day, written }: Written,
) {
  await db.run(
    sql(
      "UPDATE calendar_pieces SET occurrence = ?, piece_day = ?, written = ?, next = NULL WHERE workspace_id = ? AND user_id = ? AND entry_id = ?",
      [occurrence, day, written, workspaceId, userId, entryId],
    ),
  );
}

export async function forget(
  { db, workspaceId, userId }: Owner,
  { occurrence, day }: Place,
) {
  await db.run(
    sql(
      "DELETE FROM calendar_pieces WHERE workspace_id = ? AND user_id = ? AND occurrence = ? AND piece_day = ?",
      [workspaceId, userId, occurrence, day],
    ),
  );
}

/** The entry is gone: let go of its row. */
export async function forgetEntry(
  { db, workspaceId, userId }: Owner,
  entryId: string,
) {
  await db.run(
    sql(
      "DELETE FROM calendar_pieces WHERE workspace_id = ? AND user_id = ? AND entry_id = ?",
      [workspaceId, userId, entryId],
    ),
  );
}
