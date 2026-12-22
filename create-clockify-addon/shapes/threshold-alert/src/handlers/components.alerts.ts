import {
  dropdown,
  link,
  number,
  projectNames,
  text,
  viewerCalendar,
} from "@apet97/clockify-addon-sdk/define";
import { form, table } from "@apet97/clockify-addon-sdk/ui/blocks";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import type { ComponentHandler } from "../generated/handlers.js";
import { page } from "../generated/pages.js";
import { alertCount, alerts, database, type Delivery } from "../lib/alerts.js";
import { configOf, LIMITS, type Limit } from "../lib/config.js";
import { stored } from "../lib/stored.js";
import { LATE_DAYS } from "../lib/usage.js";

const DELIVERIES: Readonly<Record<Delivery, string>> = {
  pending: "Waits",
  delivered: "Delivered",
  refused: "Refused",
  uncertain: "Sent, without a confirmation",
  unsent: "Not sent: no address",
};
const hours = (ms: number) => (ms / 3_600_000).toFixed(2);

const handler: ComponentHandler<"components.alerts"> = async (ctx) => {
  const db = database(ctx.db);
  const config = await configOf(ctx.storage);
  const { timeZone } =
    config ?? (await viewerCalendar(ctx.clockify, ctx.claims));
  const names = await projectNames(ctx.clockify);
  return defineComponent({
    ...page("components.alerts"),
    body: [
      config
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
              DELIVERIES[delivery] + (reason ? `: ${reason}` : ""),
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
        fields: [
          {
            ...dropdown({
              id: "project",
              name: "Project",
              allowedValues: ["", ...names.keys()],
              value: "",
              required: true,
            }),
            labels: { "": "Choose a project", ...Object.fromEntries(names) },
          },
          number({
            id: "hours",
            name: "Hours for each month",
            value: 0,
            required: true,
            description: "0 removes the limit.",
          }),
        ],
        submit: "Set the limit",
        values: {},
      }),
      form({
        id: "configure",
        action: "/actions/configure",
        fields: [
          text({
            id: "percents",
            name: "Thresholds",
            value: "80, 100",
            required: true,
            description: "Percentages of the limit, separated by commas.",
          }),
          link({
            id: "destination",
            name: "Address",
            value: "",
            description:
              "Each alert goes to this https address once. Leave it empty to list the alerts only.",
          }),
          text({
            id: "timeZone",
            name: "Time zone",
            value: "UTC",
            required: true,
          }),
        ],
        submit: "Save",
        values: {
          timeZone,
          ...(config && {
            percents: config.percents.join(", "),
            destination: config.destination ?? "",
          }),
        },
      }),
    ],
  })(ctx);
};
export default handler;
