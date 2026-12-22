import { userNames } from "@apet97/clockify-addon-sdk/define";
import { form, html, table } from "@apet97/clockify-addon-sdk/ui/blocks";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import type { ComponentHandler } from "../generated/handlers.js";
import { page } from "../generated/pages.js";
import { isOver, weekdayOf } from "../lib/days.js";
import { slackFields, switchFields } from "../lib/forms.js";
import { makePlan, PROFILES, UNREAD, type Plan } from "../lib/plan.js";
import { ask, TOKEN } from "../lib/slack.js";
import { database, readReminders, type Reminder } from "../lib/store.js";

/** The job runs every five minutes. After this time without a run, Cloudflare does not start it. */
const LATE_MS = 15 * 60_000;
const TOO_LATE = " 12:00 came before the next try.";

const instant = (at: number) =>
  `${new Date(at).toISOString().slice(0, 16).replace("T", " ")} UTC`;
const dayName = (day: string) => {
  const name = weekdayOf(day);
  return `${name[0]}${name.slice(1).toLowerCase()} ${day}`;
};

/** What the settings of the workspace leave out. */
function approvalNote({ rules }: Plan): string | undefined {
  const { approvalEnabled = true, approvalPeriod = "WEEKLY" } =
    rules.approvalSettings ?? {};
  if (!approvalEnabled)
    return "This workspace does not use approval, so nobody gets a reminder.";
  if (approvalPeriod !== "WEEKLY")
    return "This workspace does not approve time by the week, so nobody gets a reminder on Monday.";
}

/** Everybody without a reminder, with the reason. A reminder that is out stays out, whatever changes later. */
function noReminder(
  { mornings }: Plan,
  reminders: readonly Reminder[],
  names: ReadonlyMap<string, string>,
  now: number,
) {
  const rows = mornings.flatMap(({ day, userId, end, reason }) => {
    const reminder = reminders.find(
      (one) => one.day === day && one.userId === userId,
    );
    const over = isOver(end, now);
    let why = reminder ? reminder.reason : reason;
    if (over && reminder?.outcome === "waiting") why += TOO_LATE;
    // Of a morning before the add-on or the person came, nobody has to know a profile.
    if (over && why === UNREAD) why = undefined;
    return why ? [{ day, userId, name: names.get(userId)!, why }] : [];
  });
  return table({
    caption: "No reminder this week",
    rows,
    key: ({ day, userId }) => `${day} ${userId}`,
    order: (a, b) => a.day.localeCompare(b.day) || a.name.localeCompare(b.name),
    empty: "Nobody has a reason of their own this week.",
    columns: [
      { label: "Day", value: ({ day }) => dayName(day) },
      { label: "Person", value: ({ name }) => name, rowHeader: true },
      { label: "Reason", value: ({ why }) => why },
    ],
  });
}

const handler: ComponentHandler<"components.reminders"> = async (ctx) => {
  const token = await ctx.secrets.get(TOKEN);
  const [plan, names, slack, job] = await Promise.all([
    makePlan(ctx, PROFILES),
    userNames(ctx.clockify),
    token === undefined
      ? undefined
      : ask(ctx.outside.slack, token, "/auth.test"),
    ctx.jobs.status("remind"),
  ]);
  const reminders = await readReminders(database(ctx.db), ctx);
  const people = new Map(
    plan.people.map(({ id, email }) => [id, names.get(id) ?? email] as const),
  );
  const notes = [
    approvalNote(plan),
    !slack && "Slack is not connected, so nobody gets a reminder.",
    slack &&
      !slack.ok &&
      `Slack answered ${slack.error} to the saved token, so nobody gets a reminder now.`,
    !job &&
      "The add-on has not looked for reminders yet. It does so every five minutes.",
    job &&
      ctx.now() - job.updatedAt > LATE_MS &&
      `The add-on last looked for reminders at ${instant(job.updatedAt)}. Check the cron trigger of its Worker.`,
    job &&
      ["failed", "interrupted"].includes(job.state) &&
      `The run at ${instant(job.updatedAt)} failed, so reminders can be missing. The log of the Worker has the error.`,
  ];
  const sent = (on: string) =>
    reminders.filter(({ day, outcome }) => day === on && outcome === "sent")
      .length;
  return defineComponent({
    ...page("components.reminders"),
    body: html`
      ${notes.map((note) => note && html`<p><strong>${note}</strong></p>`)}
      <p>
        From 9:00 to 12:00 on the person's own clock, the add-on writes in
        Slack: on Monday to everybody who has not submitted the timesheet of
        last week, on Wednesday to the managers of open timesheets. Sent this
        week: ${sent(plan.monday)} on Monday, ${sent(plan.wednesday)} on
        Wednesday.
      </p>
      ${noReminder(plan, reminders, people, ctx.now())}
      <h2>Single people</h2>
      ${form({
        id: "switch",
        action: "/actions/switch",
        fields: switchFields(people),
        values: { person: "" },
        submit: "Save",
      })}
      <h2>Slack</h2>
      ${form({
        id: "slack",
        action: "/actions/connect",
        fields: slackFields(slack !== undefined),
        submit: "Test and save",
      })}
    `,
  })(ctx);
};
export default handler;
