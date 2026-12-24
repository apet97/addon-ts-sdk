import { viewerCalendar } from "@apet97/clockify-addon-sdk/define";
import {
  date,
  form,
  FormError,
  html,
  parseQuery,
  table,
} from "@apet97/clockify-addon-sdk/ui/blocks";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import { dayIn, localPeriod } from "@apet97/clockify115-sdk/dates";
import type { ComponentHandler } from "../generated/handlers.js";
import { page } from "../generated/pages.js";
import { teamReport, type Line } from "../lib/report.js";
import { label, mostTimeFirst } from "../lib/subjects.js";

// Clockify refuses a report over 31 days on the plan FREE. To allow more, raise this limit and set
// "minimalSubscriptionPlan": "BASIC" in addon.spec.json.
const MAX_DAYS = 31;
const DAY_MS = 86_400_000;

const hours = (seconds: number) => (seconds / 3600).toFixed(2);

const linesTable = (caption: string, rows: readonly Line[]) =>
  table({
    caption,
    rows,
    key: ({ subject }) => (subject.kind === "none" ? "" : subject.id),
    order: mostTimeFirst,
    empty: "There is no time in this range.",
    columns: [
      {
        label: "Name",
        value: ({ subject }) => label(subject, "No project"),
        rowHeader: true,
      },
      { label: "Hours", value: ({ seconds }) => hours(seconds) },
    ],
  });

const handler: ComponentHandler<"components.report"> = async (ctx) => {
  const { timeZone, weekStart } = await viewerCalendar(
    ctx.clockify,
    ctx.claims,
  );
  const week = localPeriod(dayIn(ctx.now(), timeZone), {
    timeZone,
    period: "week",
    weekStart,
  });
  const range = [
    date({ id: "from", name: "From", value: week.from, required: true }),
    date({ id: "to", name: "To", value: week.through, required: true }),
  ];
  const { from, to } = parseQuery(range, ctx.request.query);
  if (to < from) throw new FormError({ to: "Choose a day after From." });
  if (Date.parse(to) - Date.parse(from) >= MAX_DAYS * DAY_MS)
    throw new FormError({ to: `Choose at most ${MAX_DAYS} days.` });
  const report = await teamReport(ctx.clockify, { from, to, timeZone });
  return defineComponent({
    ...page("components.report"),
    body: [
      form({
        id: "range",
        fields: range,
        submit: "Show",
        values: { from, to },
      }),
      ...(report
        ? [
            html`<p>
              ${hours(report.seconds)} hours from ${from} to ${to}. The days are
              in the time zone ${timeZone}.
            </p>`,
            linesTable("People", report.people),
            linesTable("Projects", report.projects),
          ]
        : [
            "People changed time entries while the page read them. Press Show to read them again.",
          ]),
    ],
  })(ctx);
};
export default handler;
