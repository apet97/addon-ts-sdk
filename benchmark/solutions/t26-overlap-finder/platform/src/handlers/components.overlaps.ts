import {
  isAdmin,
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
import { dayIn, localPeriod } from "@apet97/clockify115-sdk/dates";
import type { ComponentHandler } from "../generated/handlers.js";
import { page } from "../generated/pages.js";
import { findOverlaps, type Overlap, type Span } from "../lib/overlaps.js";

const handler: ComponentHandler<"components.overlaps"> = async (ctx) => {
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
  const overlaps = await findOverlaps(ctx, ctx.days(from, to, timeZone));

  // Only an admin sees other people, so only an admin needs their names.
  const names = isAdmin(ctx) ? await userNames(ctx.clockify) : undefined;
  const person = {
    label: "Person",
    value: ({ userId }: Overlap) => names?.get(userId) ?? userId,
    rowHeader: true,
  };
  const time = new Intl.DateTimeFormat("en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone,
  });
  const entry = ({ description, start, end }: Span) =>
    html`${description || "No description"}<br />${time.formatRange(
        start,
        end,
      )}`;
  return defineComponent({
    ...page("components.overlaps"),
    body: [
      form({
        id: "range",
        fields: range,
        submit: "Show",
        values: { from, to },
      }),
      html`<p>
        ${names ? "Everyone's entries" : "Your entries"} that start from ${from}
        to ${to}. The days and times are in the time zone ${timeZone}.
      </p>`,
      table<Overlap>({
        caption: "Overlapping entries",
        rows: overlaps,
        key: ({ first, second }) => `${first.id} ${second.id}`,
        order: (a, b) =>
          a.first.start - b.first.start || a.second.start - b.second.start,
        empty: "No entries overlap in this range.",
        columns: [
          ...(names ? [person] : []),
          { label: "First entry", value: ({ first }) => entry(first) },
          { label: "Second entry", value: ({ second }) => entry(second) },
          { label: "Shared minutes", value: ({ minutes }) => minutes },
        ],
      }),
    ],
  })(ctx);
};
export default handler;
