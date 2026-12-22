import {
  dayWindow,
  dropdownMultiple,
  text,
  timeEntriesIn,
  userNames,
  viewerCalendar,
} from "@apet97/clockify-addon-sdk/define";
import {
  date,
  form,
  FormError,
  html,
  parseQuery,
  table,
} from "@apet97/clockify-addon-sdk/ui/blocks";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import { dayIn } from "@apet97/clockify115-sdk/dates";
import type { ComponentHandler } from "../generated/handlers.js";
import { page } from "../generated/pages.js";
import { wrong } from "../lib/rule.js";
import { MAX_ENTRIES, RUNS, unfinished, type Run } from "../lib/runs.js";
import { stored } from "../lib/stored.js";

const DAY_MS = 86_400_000;
const DAYS_BACK = 30;
const MAX_DAYS = 366;

const handler: ComponentHandler<"components.fix"> = async (ctx) => {
  const { timeZone } = await viewerCalendar(ctx.clockify, ctx.claims);
  const now = ctx.now();
  const range = [
    date({
      id: "from",
      name: "From",
      value: dayIn(now - DAYS_BACK * DAY_MS, timeZone),
      required: true,
    }),
    date({
      id: "to",
      name: "To",
      value: dayIn(now, timeZone),
      required: true,
    }),
  ];
  const { from, to } = parseQuery(range, ctx.request.query);
  if (to < from) throw new FormError({ to: "Choose a day after From." });
  if (Date.parse(to) - Date.parse(from) >= MAX_DAYS * DAY_MS)
    throw new FormError({ to: `Choose at most ${MAX_DAYS} days.` });
  const names = await userNames(ctx.clockify);
  const time = new Intl.DateTimeFormat("en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone,
  });
  const labels = new Map<string, string>();
  for await (const entry of timeEntriesIn(
    ctx.clockify,
    dayWindow(from, to, timeZone),
    { types: ["REGULAR"] },
  ))
    if (wrong(entry))
      labels.set(
        entry.id,
        `${names.get(entry.userId) ?? entry.userId}, ${time.format(Date.parse(entry.timeInterval.start))}`,
      );
  const shown = [...labels.keys()].slice(0, MAX_ENTRIES);
  const last = (await stored<Run>(ctx.storage, RUNS))
    .sort((a, b) => a.startedAt - b.startedAt)
    .at(-1);
  const running =
    last && (await ctx.jobs.status(last.id))?.status === "running";
  const state = running
    ? ", which still runs"
    : last && unfinished(last)
      ? ", which stopped. The add-on goes on with the entries that wait within an hour"
      : "";
  return defineComponent({
    ...page("components.fix"),
    body: [
      form({
        id: "range",
        fields: range,
        submit: "Show",
        values: { from, to },
      }),
      html`<p>
        ${labels.size} entries have no description. The days are in the time
        zone ${timeZone}.
        ${labels.size > shown.length && `The list shows the first ${shown.length}.`}
        Nothing changes before you choose entries and press Fix.
      </p>`,
      shown.length === 0
        ? ""
        : form({
            id: "apply",
            action: "/actions/apply",
            fields: [
              {
                ...dropdownMultiple({
                  id: "entries",
                  name: "Entries to fix",
                  allowedValues: shown,
                  value: [],
                  required: true,
                }),
                labels: Object.fromEntries(labels),
              },
              text({ id: "text", name: "Text", value: "", required: true }),
            ],
            submit: "Fix",
            values: {},
          }),
      !last
        ? ""
        : table({
            caption: `The last fix${state}`,
            rows: Object.entries(last.outcomes),
            key: ([id]) => id,
            empty: "",
            columns: [
              { label: "Entry", value: ([id]) => id, rowHeader: true },
              { label: "Outcome", value: ([, outcome]) => outcome },
            ],
          }),
    ],
  })(ctx);
};
export default handler;
