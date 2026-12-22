import {
  projectNames,
  viewerCalendar,
} from "@apet97/clockify-addon-sdk/define";
import { form, table } from "@apet97/clockify-addon-sdk/ui/blocks";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import type { ComponentHandler } from "../generated/handlers.js";
import { page } from "../generated/pages.js";
import { alertCount, alerts, database, type Alert } from "../lib/alerts.js";
import {
  configOf,
  limitFields,
  LIMITS,
  settingsFields,
  SIGNING_SECRET,
  type Limit,
} from "../lib/config.js";
import { stored } from "../lib/stored.js";
import { LATE_DAYS } from "../lib/usage.js";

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
  const settings = await configOf(ctx.storage);
  const { timeZone } =
    settings ?? (await viewerCalendar(ctx.clockify, ctx.claims));
  const signed = (await ctx.secrets.get(SIGNING_SECRET)) !== undefined;
  const names = await projectNames(ctx.clockify);
  return defineComponent({
    ...page("components.alerts"),
    body: [
      settings
        ? `The add-on checks the hours of the month once each hour. In the first ${LATE_DAYS} days of a month it also checks the month before, for time that somebody saved late.`
        : "Save the settings to start the checks.",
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
        rows: await stored<Limit>(ctx.storage, LIMITS),
        key: ({ projectId }) => projectId,
        empty: "No project has a limit.",
        columns: [
          {
            label: "Project",
            value: ({ projectId }) => names.get(projectId) ?? projectId,
            rowHeader: true,
          },
          { label: "Hours", value: (row) => row.hours },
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
