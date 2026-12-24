import {
  projectNames,
  viewerCalendar,
} from "@apet97/clockify-addon-sdk/define";
import { form, html, table } from "@apet97/clockify-addon-sdk/ui/blocks";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import type { ComponentHandler } from "../generated/handlers.js";
import { page } from "../generated/pages.js";
import { alertCount, alerts, database, type Alert } from "../lib/alerts.js";
import {
  limitFields,
  LIMITS,
  limitsOf,
  SETTINGS,
  settingsFields,
  SIGNING_SECRET,
  type Limit,
  type Settings,
} from "../lib/config.js";
import { stored } from "../lib/stored.js";

const MESSAGES: Readonly<Record<Alert["delivery"], string>> = {
  waiting: "Waits",
  delivered: "Delivered",
  refused: "Refused",
  unknown: "Sent, without a confirmation",
  unsent: "Not sent: no address",
};
const hours = (ms: number) => (ms / 3_600_000).toFixed(2);

const handler: ComponentHandler<"components.alerts"> = async (ctx) => {
  const db = database(ctx.db);
  const settings = (await stored<Settings>(ctx.storage, SETTINGS)).at(-1);
  const { timeZone } =
    settings ?? (await viewerCalendar(ctx.clockify, ctx.claims));
  const signed = (await ctx.secrets.get(SIGNING_SECRET)) !== undefined;
  const names = await projectNames(ctx.clockify);
  const job = await ctx.jobs.status("check");
  const time = new Intl.DateTimeFormat("en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone,
  });
  return defineComponent({
    ...page("components.alerts"),
    body: [
      settings
        ? "The add-on checks the hours of this month and of the month before once each hour. The time of limited accounts, such as people who only use a kiosk, can be missing."
        : "Save the settings to start the checks.",
      job && ["failed", "interrupted"].includes(job.state)
        ? html`<p>
            <strong>
              ${`The check at ${time.format(job.updatedAt)} failed, so alerts can be missing.`}
              The add-on checks again within an hour.
            </strong>
          </p>`
        : "",
      table({
        caption: "Alerts, newest first",
        rows: await alerts(db, ctx.workspaceId),
        total: await alertCount(db, ctx.workspaceId),
        key: ({ id }) => id,
        empty: "No alerts yet.",
        columns: [
          {
            label: "Project",
            value: (row) => row.projectName,
            rowHeader: true,
          },
          { label: "Month", value: (row) => row.period },
          { label: "Threshold", value: (row) => `${row.percent} %` },
          {
            label: "Hours",
            value: (row) => `${hours(row.usedMs)} of ${hours(row.limitMs)}`,
          },
          {
            label: "Message",
            value: ({ delivery, reason }) =>
              MESSAGES[delivery] + (reason ? `: ${reason}` : ""),
          },
        ],
      }),
      table({
        caption: "Limits for each month",
        // Nobody can choose a deleted project in the form, so its limit is not listed.
        rows: [...limitsOf(await stored<Limit>(ctx.storage, LIMITS))].filter(
          ([projectId]) => names.has(projectId),
        ),
        key: ([projectId]) => projectId,
        empty: "No project has a limit.",
        columns: [
          {
            label: "Project",
            value: ([projectId]) => names.get(projectId),
            rowHeader: true,
          },
          { label: "Hours", value: ([, limit]) => limit },
        ],
      }),
      form({
        id: "limit",
        action: "/actions/limit",
        fields: limitFields(names),
        submit: "Set the limit",
        values: {},
      }),
      form({
        id: "configure",
        action: "/actions/configure",
        fields: settingsFields(signed),
        submit: "Save",
        values: {
          timeZone,
          ...(settings && {
            percents: settings.percents.join(", "),
            destination: settings.destination ?? "",
          }),
        },
      }),
    ],
  })(ctx);
};
export default handler;
