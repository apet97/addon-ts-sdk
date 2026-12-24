import {
  forEachRecord,
  projectManagers,
} from "@apet97/clockify-addon-sdk/define";
import type { Context } from "../generated/context.js";
import { readTimesheets, type Timesheet } from "./clockify.js";
import { isUnderWay } from "./days.js";
import { teams } from "./managers.js";
import { UNREAD, type Morning, type Plan } from "./plan.js";

type Remind = Pick<Context["jobs.remind"], "clockify" | "storage">;

/** A reminder for one morning. */
export interface Due extends Morning {
  readonly text: string;
}

const TO_APPROVE = "Timesheets wait for your approval in Clockify.";
const NO_MANAGER =
  "Timesheets wait for approval in Clockify, and no manager gets a reminder about them today.";

/**
 * Who can approve the open timesheets and works on Wednesday, with the text for each. When Clockify does not say who
 * manages somebody, the timesheets of the others count, and `failure` has the error. In a large workspace, some people
 * wait for the next run.
 */
async function approvers(
  ctx: Remind,
  { rules, mornings, wednesday }: Plan,
  timesheets: readonly Timesheet[],
): Promise<{ texts: ReadonlyMap<string, string>; failure?: unknown }> {
  const roles = rules.approvalSettings?.approvalRoles ?? ["TEAM_MANAGER"];
  const ofPerson = roles.includes("TEAM_MANAGER")
    ? await teams(ctx, wednesday)
    : undefined;
  const ofProject = roles.includes("PROJECT_MANAGER")
    ? await projectManagers(ctx.clockify)
    : undefined;
  // Nobody knows yet whether an unread manager works today, so the timesheet waits for the next run.
  const here = mornings.flatMap(({ day, person, reason }) =>
    day === wednesday && (!reason || reason === UNREAD) ? [person] : [],
  );
  // Clockify can name the managers of one person only, and a person can have many open timesheets.
  const sheets = Map.groupBy(timesheets, ({ ownerId }) => ownerId);
  const texts = new Map<string, string>();
  let alone = false;
  let waiting = false;
  let failure: unknown;
  try {
    await forEachRecord(sheets, async ([ownerId, own]) => {
      const team = ofPerson ? await ofPerson.of(ownerId) : [];
      if (!team) {
        waiting = true;
        return;
      }
      for (const { projectIds } of own) {
        const managers = new Set([
          ...team,
          ...(ofProject ? projectIds.map(ofProject) : []).flatMap(
            ({ people, standIn }) =>
              standIn ? [] : people.map(({ id }) => id),
          ),
        ]);
        const present = here.filter(({ id }) => managers.has(id));
        for (const { id } of present) texts.set(id, TO_APPROVE);
        if (!present.length) alone = true;
      }
    });
  } catch (error) {
    failure = error;
  }
  await ofPerson?.keep();
  // An admin can be the manager of somebody who waits, and gets one message in a morning.
  if (alone && !waiting)
    for (const { id, admin } of here)
      if (admin && !texts.has(id)) texts.set(id, NO_MANAGER);
  return { texts, failure };
}

/**
 * The reminders of each morning that has begun and was not over when the job looked last. After a pause of the job, some
 * of them come too late to go out, and the tab names these people. `unread` are the mornings of people whose profile
 * nobody has read yet, so that the tab can name them too.
 */
export async function dueReminders(
  ctx: Remind,
  plan: Plan,
  { lookedAt, now }: { readonly lookedAt: number; readonly now: number },
): Promise<{ due: Due[]; unread: Morning[]; failure?: unknown }> {
  const begun = plan.mornings.filter((morning) =>
    isUnderWay(morning, lookedAt, now),
  );
  const unread = begun.filter(({ reason }) => reason === UNREAD);
  const open = begun.filter(({ reason }) => !reason);
  if (!open.length) return { due: [], unread };
  const { approvals } = ctx.clockify;
  // A timesheet that somebody approves between the two reads is in both lists. The other order would lose it.
  const pending = await readTimesheets(approvals, "PENDING");
  const weeks = open.flatMap(({ week }) =>
    week ? [Date.parse(week.start)] : [],
  );
  const approved = weeks.length
    ? await readTimesheets(approvals, "APPROVED", Math.min(...weeks))
    : [];
  const submitted = [...pending, ...approved];
  const { texts, failure } = open.some(({ day }) => day === plan.wednesday)
    ? await approvers(ctx, plan, pending)
    : {};
  const due = open.flatMap((morning) => {
    const { userId, week } = morning;
    if (!week)
      return texts?.has(userId)
        ? [{ ...morning, text: texts.get(userId)! }]
        : [];
    const [from, until] = [Date.parse(week.start), Date.parse(week.end)];
    if (
      submitted.some(
        ({ ownerId, middle }) =>
          ownerId === userId && from <= middle && middle < until,
      )
    )
      return [];
    const text = `Your timesheet for ${week.from} to ${week.through} is not submitted yet. Please submit it in Clockify.`;
    return [{ ...morning, text }];
  });
  return { due, unread, failure };
}
