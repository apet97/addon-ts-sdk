import {
  date,
  form,
  hidden,
  list,
  MAX_ROWS,
  table,
} from "@apet97/clockify-addon-sdk/ui/blocks";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import type { ComponentHandler } from "../generated/handlers.js";
import { page } from "../generated/pages.js";
import { nameOf, people, type People } from "../lib/people.js";
import {
  allPeriods,
  periodOf,
  PERIOD_MS,
  type Period,
} from "../lib/periods.js";

/** The page shows hundredths of an hour: 36 seconds each. */
const UNIT = 36;
const hours = (seconds: number) =>
  (Math.round(seconds / UNIT) / 100).toFixed(2);

/**
 * The seconds to show for each person, in whole hundredths of an hour that add up to those of the week: every line
 * is rounded down, and the hundredths that are left go to the lines that lost most.
 */
function shares(lines: Period["lines"]): Map<string, number> {
  const sum = lines.reduce((total, line) => total + line.seconds, 0);
  const lost = lines.reduce((total, line) => total + (line.seconds % UNIT), 0);
  const left = Math.round(sum / UNIT) - (sum - lost) / UNIT;
  return new Map(
    [...lines]
      .sort((a, b) => (b.seconds % UNIT) - (a.seconds % UNIT))
      .map(({ userId, seconds }, index) => [
        userId,
        seconds - (seconds % UNIT) + (index < left ? UNIT : 0),
      ]),
  );
}

/** The order of the history. It also decides which steps are in the first part of a long one. */
const newestFirst = (a: { at: number }, b: { at: number }) => b.at - a.at;

function status(period: Period, config: People): string {
  const flag = period.changedAfterExport
    ? " The time changed after the export was sent: correct it in the payroll system."
    : "";
  switch (period.stage) {
    case "preparing":
      return "Preparing.";
    case "open":
      return "Waiting for a manager's approval.";
    case "approved":
      return `Approved by ${nameOf(config, period.approval?.by ?? "?")}. Waiting for payroll.`;
    case "confirmed":
      switch (period.export?.status) {
        case "refused":
          return `Confirmed. The payroll system refused the export (${period.export.reason ?? ""}). Payroll can try again.${flag}`;
        case "uncertain":
          return `Confirmed. The export's answer was lost. Every hour the add-on asks the payroll system, at the address that the week went to. If the export address changed, an admin saves that address again.${flag}`;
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

/** One table or list holds at most MAX_ROWS rows. More rows go into several, each with its part in the label. */
function parts<Row, Block>(
  label: string,
  rows: readonly Row[],
  block: (label: string, rows: readonly Row[]) => Block,
): Block[] {
  const count = Math.max(1, Math.ceil(rows.length / MAX_ROWS));
  return Array.from({ length: count }, (_, index) =>
    block(
      count === 1 ? label : `${label}, part ${index + 1} of ${count}`,
      rows.slice(index * MAX_ROWS, (index + 1) * MAX_ROWS),
    ),
  );
}

/** Each person's hours in a week that waits for a decision, for the people who decide. */
function lines(period: Period) {
  if (period.stage !== "open" && period.stage !== "approved") return [];
  const share = shares(period.lines);
  return parts(
    `Hours per person, week ${period.start}`,
    period.lines,
    (caption, rows) =>
      table({
        caption,
        columns: [
          {
            label: "Person",
            value: (line) => line.label ?? line.name,
            rowHeader: true,
          },
          {
            label: "Hours",
            value: (line) => hours(share.get(line.userId) ?? 0),
          },
        ],
        rows,
        key: (line) => line.userId,
        empty: "Nobody has time in this week.",
      }),
  );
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
  const done = periods
    .flatMap((period) =>
      period.history.map((transition, index) => ({
        ...transition,
        key: `${period.start}-${index}`,
        start: period.start,
      })),
    )
    .sort(newestFirst);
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
          date({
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
          { label: "Status", value: (period) => status(period, config) },
        ],
        rows: periods,
        key: (period) => period.start,
        empty: "No week is prepared yet.",
      }),
      ...periods.flatMap((period) => [
        ...(duties.length ? lines(period) : []),
        ...steps(period),
      ]),
      ...parts("Who did what", done, (label, items) =>
        list({
          label,
          items,
          key: (item) => item.key,
          order: newestFirst,
          empty: "Nothing happened yet.",
          value: (item) =>
            `${new Date(item.at).toISOString().slice(0, 19).replace("T", " ")} UTC: week ${item.start}, ${item.event} by ${nameOf(config, item.by)}${item.detail ? ` (${item.detail})` : ""}`,
        }),
      ),
    ],
  })(ctx);
};
export default handler;
