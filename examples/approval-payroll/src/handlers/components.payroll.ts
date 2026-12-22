import { text } from "@apet97/clockify-addon-sdk/define";
import {
  form,
  hidden,
  list,
  table,
} from "@apet97/clockify-addon-sdk/ui/blocks";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import type { ComponentHandler } from "../generated/handlers.js";
import { page } from "../generated/pages.js";
import { people } from "../lib/people.js";
import {
  allPeriods,
  periodOf,
  PERIOD_MS,
  type Period,
} from "../lib/periods.js";

const hours = (seconds: number) => (seconds / 3600).toFixed(2);

function status(period: Period): string {
  const flag = period.changedAfterExport
    ? " The time changed after the export was sent: correct it in the payroll system."
    : "";
  switch (period.stage) {
    case "preparing":
      return "Preparing.";
    case "open":
      return "Waiting for a manager's approval.";
    case "approved":
      return `Approved by ${period.approval?.by ?? "?"}. Waiting for payroll.`;
    case "confirmed":
      switch (period.export?.status) {
        case "refused":
          return `Confirmed. The payroll system refused the export (${period.export.reason ?? ""}). Payroll can try again.${flag}`;
        case "uncertain":
          return `Confirmed. The export's answer was lost; the add-on checks with the payroll system every hour.${flag}`;
        case "queued":
        case "sending":
        case "sent":
        case undefined:
          return `Confirmed. Exporting.${flag}`;
      }
    case "exported":
      return `Exported.${flag}`;
    case "changed":
      return "The time changed after the period was prepared or approved. A manager prepares it again.";
  }
}

/** One button for each step a person can take on a period. The server checks who sends it. */
function steps(period: Period) {
  const fields = [
    hidden({ id: "period", value: period.start }),
    hidden({ id: "digest", value: period.digest }),
  ];
  const id = period.start.replaceAll("-", "");
  switch (period.stage) {
    case "open":
      return [
        form({
          id: `approve${id}`,
          action: "/actions/approve",
          fields,
          submit: `Approve ${period.start}`,
        }),
      ];
    case "approved":
      return [
        form({
          id: `confirm${id}`,
          action: "/actions/confirm",
          fields,
          submit: `Confirm ${period.start}`,
        }),
      ];
    case "changed":
      return [
        form({
          id: `prepare${id}`,
          action: "/actions/prepare",
          fields: fields.slice(0, 1),
          submit: `Prepare ${period.start} again`,
        }),
      ];
    case "confirmed":
      return period.export?.status === "refused"
        ? [
            form({
              id: `retry${id}`,
              action: "/actions/retry",
              fields: fields.slice(0, 1),
              submit: `Export ${period.start} again`,
            }),
          ]
        : [];
    case "preparing":
    case "exported":
      return [];
  }
}

/** Each person's hours in a week that waits for a decision, for the people who decide. */
function lines(period: Period) {
  if (period.stage !== "open" && period.stage !== "approved") return [];
  return [
    table({
      caption: `Hours per person, week ${period.start}`,
      columns: [
        { label: "Person", value: (line) => line.name, rowHeader: true },
        { label: "Hours", value: (line) => hours(line.seconds) },
      ],
      rows: period.lines,
      key: (line) => line.userId,
      empty: "Nobody has time in this week.",
    }),
  ];
}

const handler: ComponentHandler<"components.payroll"> = async (ctx) => {
  const [periods, config] = await Promise.all([
    allPeriods(ctx.storage),
    people(ctx.storage),
  ]);
  const duties = [
    config.managers.includes(ctx.userId) && "manager",
    config.payroll.includes(ctx.userId) && "payroll officer",
  ].filter(Boolean);
  const lastWeek = periodOf(ctx.now() - PERIOD_MS);
  return defineComponent({
    ...page("components.payroll"),
    body: [
      duties.length
        ? `You are a ${duties.join(" and ")}.`
        : "You can see the weeks. An admin names the managers and payroll officers in the settings.",
      form({
        id: "prepare",
        action: "/actions/prepare",
        fields: [
          text({
            id: "period",
            name: "Week starting (Monday)",
            value: lastWeek,
          }),
        ],
        submit: "Prepare week",
        values: {},
      }),
      table({
        caption: "Weeks",
        columns: [
          { label: "Week", value: (period) => period.start, rowHeader: true },
          {
            label: "Hours",
            value: (period) =>
              hours(period.lines.reduce((sum, line) => sum + line.seconds, 0)),
          },
          { label: "Status", value: status },
        ],
        rows: periods,
        key: (period) => period.start,
        empty: "No week is prepared yet.",
      }),
      ...periods.flatMap((period) => [
        ...(duties.length ? lines(period) : []),
        ...steps(period),
      ]),
      list({
        label: "Who did what",
        items: periods.flatMap((period) =>
          period.history.map((transition, index) => ({
            ...transition,
            key: `${period.start}-${index}`,
            start: period.start,
          })),
        ),
        key: (item) => item.key,
        order: (a, b) => b.at - a.at,
        empty: "Nothing happened yet.",
        value: (item) =>
          `${new Date(item.at).toISOString()}: week ${item.start}, ${item.event} by ${item.by}${item.detail ? ` (${item.detail})` : ""}`,
      }),
    ],
  })(ctx);
};
export default handler;
