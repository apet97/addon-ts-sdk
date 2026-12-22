import {
  sql,
  sqlInt,
  sqlText,
  type SqlDatabase,
  type SqlStatement,
} from "@apet97/clockify-addon-sdk/stores/sql";
import type { Profile } from "./clockify.js";

export interface Installation {
  readonly workspaceId: string;
  readonly addonId: string;
}

/** What the add-on keeps about a person: the switch of the admins, and the profile as Clockify gave it last. */
export interface Known {
  readonly switchedOff: boolean;
  readonly profile: Profile | undefined;
  /** When the add-on last asked for the profile. */
  readonly readAt: number;
}

/** The key of a reminder: one person and one morning. */
export interface Turn {
  readonly day: string;
  readonly userId: string;
}

/** A reminder that is due. It waits until Slack took it, and is unknown when Slack's answer was lost. */
export interface Reminder extends Turn {
  readonly outcome: "waiting" | "sent" | "unknown";
  /** Why Slack does not have it, or perhaps not. */
  readonly reason: string;
}

const HERE = "workspace_id = ? AND addon_id = ?";
/** Whether a row belongs to one of the turns in a JSON text. D1 takes 100 parameters, so many rows are one of them. */
const IN_TURNS =
  "EXISTS (SELECT 1 FROM json_each(?) WHERE value ->> 'day' = reminders.day AND value ->> 'userId' = reminders.user_id)";
const ids = ({ workspaceId, addonId }: Installation) => [workspaceId, addonId];

export function database(db: SqlDatabase | undefined): SqlDatabase {
  if (!db) throw new Error("This add-on needs its SQL store.");
  return db;
}

export async function readKnown(
  db: SqlDatabase,
  at: Installation,
): Promise<Map<string, Known>> {
  const rows = await db.run(
    sql(
      `SELECT user_id, switched_off, profile, read_at FROM people WHERE ${HERE}`,
      ids(at),
    ),
  );
  return new Map(
    rows.map(({ user_id, switched_off, profile, read_at }) => [
      sqlText(user_id, "user_id"),
      {
        switchedOff: switched_off === 1,
        profile:
          profile === null
            ? undefined
            : (JSON.parse(sqlText(profile, "profile")) as Profile),
        readAt: sqlInt(read_at, "read_at"),
      },
    ]),
  );
}

/** Keep the profiles that were read now, and take back the waiting reminders of people who get none. */
export async function storePlan(
  db: SqlDatabase,
  at: Installation,
  plan: {
    readonly now: number;
    readonly profiles: ReadonlyMap<string, Profile | undefined>;
    readonly monday: string;
    readonly without: readonly Turn[];
  },
): Promise<void> {
  const profiles = [...plan.profiles].map(([id, profile]) => ({
    id,
    profile: profile && JSON.stringify(profile),
  }));
  await db.atomic([
    // A profile that Clockify did not give now stays as it was.
    sql(
      `INSERT INTO people (workspace_id, addon_id, user_id, profile, read_at)
       SELECT ?, ?, value ->> 'id', value ->> 'profile', ? FROM json_each(?) WHERE true
       ON CONFLICT (workspace_id, addon_id, user_id)
       DO UPDATE SET profile = COALESCE(excluded.profile, people.profile), read_at = excluded.read_at`,
      [...ids(at), plan.now, JSON.stringify(profiles)],
    ),
    sql(
      `DELETE FROM reminders WHERE ${HERE}
       AND (day < ? OR (outcome = 'waiting' AND ends_at > ? AND ${IN_TURNS}))`,
      [...ids(at), plan.monday, plan.now, JSON.stringify(plan.without)],
    ),
  ]);
}

export async function readReminders(
  db: SqlDatabase,
  at: Installation,
): Promise<Reminder[]> {
  const rows = await db.run(
    sql(
      `SELECT day, user_id, outcome, reason FROM reminders WHERE ${HERE}`,
      ids(at),
    ),
  );
  return rows.map(({ day, user_id, outcome, reason }) => ({
    day: sqlText(day, "day"),
    userId: sqlText(user_id, "user_id"),
    outcome: sqlText(outcome, "outcome") as Reminder["outcome"],
    reason: sqlText(reason, "reason"),
  }));
}

/** Switch the reminders of a person off or on. A reminder that waits now does not go out any more. */
export const switchPerson = (
  at: Installation,
  userId: string,
  off: boolean,
): SqlStatement[] => [
  sql(
    `INSERT INTO people (workspace_id, addon_id, user_id, switched_off) VALUES (?, ?, ?, ?)
     ON CONFLICT (workspace_id, addon_id, user_id) DO UPDATE SET switched_off = excluded.switched_off`,
    [...ids(at), userId, off ? 1 : 0],
  ),
  sql(
    `DELETE FROM reminders WHERE ${HERE} AND user_id = ? AND outcome = 'waiting' AND ? = 1`,
    [...ids(at), userId, off ? 1 : 0],
  ),
];

/**
 * Keep a waiting row for each of these mornings, drop the rows of open mornings that are not among them any more, and
 * give the turns that are not too late in the order to send: first those that nobody tried yet, so one that fails each
 * time holds up no other.
 */
export const queueStatements = (
  at: Installation,
  due: readonly (Turn & { readonly end: number })[],
  now: number,
): SqlStatement[] => {
  const turns = JSON.stringify(
    due.map(({ day, userId, end }) => ({ day, userId, end })),
  );
  return [
    sql(
      `DELETE FROM reminders WHERE ${HERE} AND outcome = 'waiting' AND ends_at > ? AND NOT ${IN_TURNS}`,
      [...ids(at), now, turns],
    ),
    sql(
      `INSERT INTO reminders (workspace_id, addon_id, day, user_id, ends_at)
       SELECT ?, ?, value ->> 'day', value ->> 'userId', value ->> 'end' FROM json_each(?) WHERE true
       ON CONFLICT (workspace_id, addon_id, day, user_id) DO NOTHING`,
      [...ids(at), turns],
    ),
    sql(
      `SELECT day, user_id FROM reminders WHERE ${HERE} AND outcome = 'waiting' AND ends_at > ?
       ORDER BY tried_at, user_id`,
      [...ids(at), now],
    ),
  ];
};

/**
 * Take a waiting reminder just before its send. No row comes back when the morning is over, or when the person got a
 * reason for no reminder since the run began.
 */
export const takeStatement = (
  at: Installation,
  { day, userId }: Turn,
  now: number,
): SqlStatement =>
  sql(
    `UPDATE reminders SET tried_at = ?, reason = 'Perhaps not sent to Slack. The add-on stopped.'
     WHERE ${HERE} AND day = ? AND user_id = ? AND outcome = 'waiting' AND ends_at > ? RETURNING user_id`,
    [now, ...ids(at), day, userId, now],
  );

/** What came of a send. */
export const resultStatement = (
  at: Installation,
  { day, userId }: Turn,
  { outcome, reason }: Pick<Reminder, "outcome" | "reason">,
): SqlStatement =>
  sql(
    `UPDATE reminders SET outcome = ?, reason = ?
     WHERE ${HERE} AND day = ? AND user_id = ? AND outcome = 'waiting'`,
    [outcome, reason, ...ids(at), day, userId],
  );
