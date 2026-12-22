import {
  projectManagers,
  teamManagers,
} from "@apet97/clockify-addon-sdk/define";
import type { Context } from "../generated/context.js";
import { readTimesheets, type Timesheet } from "./clockify.js";
import { isOver } from "./days.js";
import { UNREAD, type Morning, type Plan } from "./plan.js";

type Clockify = Context["jobs.remind"]["clockify"];

/** A reminder for a morning that is open now. */
export interface Due extends Morning {
  readonly text: string;
}

const TO_APPROVE = "Timesheets wait for your approval in Clockify.";
const NO_MANAGER =
  "Timesheets wait for approval in Clockify, and no manager gets a reminder about them today.";

/** Who can approve the open timesheets and works on Wednesday, with the text for each. */
async function approvers(
  clockify: Clockify,
  { rules, mornings, wednesday }: Plan,
  timesheets: readonly Timesheet[],
): Promise<Map<string, string>> {
  const roles = rules.approvalSettings?.approvalRoles ?? ["TEAM_MANAGER"];
  const ofPerson = roles.includes("TEAM_MANAGER")
    ? await teamManagers(clockify)
    : undefined;
  const ofProject = roles.includes("PROJECT_MANAGER")
    ? await projectManagers(clockify)
    : undefined;
  // Nobody knows yet whether an unread manager works today, so the timesheet waits for the next run.
  const here = mornings.flatMap(({ day, person, reason }) =>
    day === wednesday && (!reason || reason === UNREAD) ? [person] : [],
  );
  const texts = new Map<string, string>();
  for (const { ownerId, projectIds } of timesheets) {
    const managers = new Set(
      [
        ...(ofPerson ? [await ofPerson(ownerId)] : []),
        ...(ofProject ? projectIds.map(ofProject) : []),
      ].flatMap(({ people, standIn }) =>
        standIn ? [] : people.map(({ id }) => id),
      ),
    );
    const present = here.filter(({ id }) => managers.has(id));
    for (const { id } of present) texts.set(id, TO_APPROVE);
    if (!present.length)
      for (const { id, admin } of here)
        if (admin && !texts.has(id)) texts.set(id, NO_MANAGER);
  }
  return texts;
}

/** The reminders that are due now. One that did not go out before 12:00 never comes later. */
export async function dueReminders(
  clockify: Clockify,
  plan: Plan,
  now: number,
): Promise<Due[]> {
  const open = plan.mornings.filter(
    ({ start, end, reason }) => !reason && start <= now && !isOver(end, now),
  );
  if (!open.length) return [];
  // A timesheet that somebody approves between the two reads is in both lists. The other order would lose it.
  const pending = await readTimesheets(clockify.approvals, "PENDING");
  const weeks = open.flatMap(({ week }) =>
    week ? [Date.parse(week.start)] : [],
  );
  const approved = weeks.length
    ? await readTimesheets(clockify.approvals, "APPROVED", Math.min(...weeks))
    : [];
  const submitted = [...pending, ...approved];
  const texts = open.some(({ day }) => day === plan.wednesday)
    ? await approvers(clockify, plan, pending)
    : undefined;
  return open.flatMap((morning) => {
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
}
