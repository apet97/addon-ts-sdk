import {
  isWorkspaceAdmin,
  type WorkingPerson,
} from "@apet97/clockify-addon-sdk/define";
import type { LocalPeriod } from "@apet97/clockify115-sdk/dates";
import { DAYS_OF_WEEK } from "@apet97/clockify115-sdk/requests";
import type { Context } from "../generated/context.js";
import { reasonOff } from "./absence.js";
import {
  readDaysOff,
  readPeople,
  readProfile,
  readRules,
  type Profile,
  type WorkspaceRules,
} from "./clockify.js";
import {
  addDays,
  isOver,
  isTimeZone,
  lastWeek,
  morningOf,
  reminderDays,
  sevenDays,
  type Weekday,
} from "./days.js";
import { database, readKnown, storePlan, type Turn } from "./store.js";

/** How many member profiles one run or one opening of the tab reads. Clockify gives them one by one. */
export const PROFILES = 20;

/** What the tab, an event and the job have in common. */
type Reader = Pick<
  Context["webhooks.timeOff"],
  "clockify" | "db" | "now" | "workspaceId" | "addonId"
>;

export interface Person {
  readonly id: string;
  readonly email: string;
  /** As Clockify names it, so it can be one that does not exist. */
  readonly timeZone: string;
  readonly admin: boolean;
  /** Somebody with a role can be the one who approves. */
  readonly hasRole: boolean;
  readonly switchedOff: boolean;
}

/** The one reason that says nothing about the person: a later run reads the profile. */
export const UNREAD = "The add-on has not read the profile yet";

/** One person in one morning. */
export interface Morning extends Turn {
  readonly person: Person;
  readonly start: number;
  readonly end: number;
  /** On Monday: the week whose timesheet is due. */
  readonly week: LocalPeriod | undefined;
  /** Why this person gets no reminder in this morning, whatever waits for them. */
  readonly reason: string | undefined;
}

export interface Plan {
  readonly monday: string;
  readonly wednesday: string;
  readonly rules: WorkspaceRules;
  readonly people: readonly Person[];
  /** The Monday of everybody, and the Wednesday of the people who have a role. */
  readonly mornings: readonly Morning[];
}

/** When a person works. The settings of the workspace count for what the person's own profile leaves open. */
const scheduleOf = (
  { id, timeZone }: Person,
  profile: Profile,
  rules: WorkspaceRules,
): WorkingPerson & { readonly weekStart: Weekday } => ({
  id,
  timeZone,
  weekStart: profile.weekStart ?? rules.weekStart ?? "MONDAY",
  workingDays:
    profile.workingDays ?? rules.workingDays ?? DAYS_OF_WEEK.slice(0, 5),
  workCapacity: profile.workCapacity ?? rules.workCapacity ?? "PT8H",
});

/**
 * Read what Clockify says now, and work out who gets no reminder this week and why. The tab, each event and each run
 * of the job come here. Nobody adds up events, so one that comes late, twice or never leaves nothing wrong behind.
 * `profiles` is how many member profiles to read, of the people whose morning is still to come: those that the add-on
 * asked for longest ago.
 */
export async function makePlan(ctx: Reader, profiles: number): Promise<Plan> {
  const db = database(ctx.db);
  const now = ctx.now();
  const { monday, wednesday } = reminderDays(now);
  const [users, rules, daysOff, known] = await Promise.all([
    readPeople(ctx.clockify),
    readRules(ctx.clockify),
    // The last week of somebody can begin 13 days before the Monday, and a day more in another time zone.
    readDaysOff(
      ctx.clockify,
      `${addDays(monday, -14)}T00:00:00Z`,
      `${addDays(wednesday, 1)}T23:59:59Z`,
    ),
    readKnown(db, ctx),
  ]);
  const { approvalEnabled = true, approvalPeriod = "WEEKLY" } =
    rules.approvalSettings ?? {};
  const people = users.map((user) => ({
    id: user.id,
    email: user.email,
    timeZone: user.settings?.timeZone ?? "none",
    admin: isWorkspaceAdmin(user),
    hasRole: Boolean(user.roles?.length),
    switchedOff: known.get(user.id)?.switchedOff ?? false,
  }));
  const turns = (approvalEnabled ? people : []).flatMap((person) =>
    [
      ...(approvalPeriod === "WEEKLY" ? [monday] : []),
      ...(person.hasRole ? [wednesday] : []),
    ].map((day) => ({
      day,
      userId: person.id,
      person,
      ...morningOf(day, person.timeZone),
    })),
  );
  const readAt = (id: string) => known.get(id)?.readAt ?? 0;
  const toCome = turns.filter(({ end }) => !isOver(end, now));
  const oldest = [...new Set(toCome.map(({ userId }) => userId))]
    .sort((a, b) => readAt(a) - readAt(b))
    .slice(0, profiles);
  const fresh = new Map(
    await Promise.all(
      oldest.map(
        async (id) => [id, await readProfile(ctx.clockify, id)] as const,
      ),
    ),
  );
  const mornings = turns.map((turn): Morning => {
    const { day, person } = turn;
    const profile = fresh.get(person.id) ?? known.get(person.id)?.profile;
    const without = (reason?: string) => ({ ...turn, week: undefined, reason });
    if (person.switchedOff) return without("Switched off by an admin");
    if (!isTimeZone(person.timeZone))
      return without(`Unknown time zone: ${person.timeZone}`);
    if (profile?.refused) return without("Clockify refused the profile");
    if (!profile) return without(UNREAD);
    const schedule = scheduleOf(person, profile, rules);
    const off = (on: string) => reasonOff(on, schedule, daysOff);
    try {
      const today = off(day);
      if (today || day !== monday) return without(today);
      const week = lastWeek(day, schedule);
      return sevenDays(week.from).every(off)
        ? without("Off for the whole week before")
        : { ...turn, week, reason: undefined };
    } catch (error) {
      // One answer of Clockify in another form, such as a working time, holds up one person only.
      if (!(error instanceof RangeError)) throw error;
      return without(error.message);
    }
  });
  await storePlan(db, ctx, {
    now,
    profiles: fresh,
    monday,
    without: mornings.flatMap(({ day, userId, reason }) =>
      reason ? [{ day, userId }] : [],
    ),
  });
  return { monday, wednesday, rules, people, mornings };
}
