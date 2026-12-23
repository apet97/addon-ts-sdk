import { form, html, table } from "@apet97/clockify-addon-sdk/ui/blocks";
import type { LinkHandler } from "../generated/handlers.js";
import { moment, period } from "../lib/format.js";
import { decisionFields, gone, opened } from "../lib/link.js";
import { view } from "../lib/reviews.js";

function hours(seconds: number) {
  const minutes = Math.round(seconds / 60);
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`;
}

const handler: LinkHandler<"links.review"> = async (ctx) => {
  const found = await opened(ctx);
  if (!found) return gone();
  const { db, review, entries, seen } = found;
  await view(db, ctx.workspaceId, ctx.now(), review, seen);
  const day = new Intl.DateTimeFormat("en-US", {
    timeZone: review.timeZone,
    weekday: "short",
    month: "short",
    day: "numeric",
  });
  const total = entries.reduce((sum, { seconds }) => sum + seconds, 0);
  return html`<p>
      ${review.approver}, check the time that ${review.ownerName} tracked for
      ${review.clientName} in ${period(review)}. Then approve or reject it. The
      link works once, until ${moment(review.expiresAt, review.timeZone)}.
    </p>
    ${table({
      caption: `Time for ${review.clientName}`,
      columns: [
        {
          label: "Day",
          value: (entry) => day.format(entry.start),
          rowHeader: true,
        },
        { label: "Project", value: (entry) => entry.project },
        {
          label: "Description",
          value: (entry) => entry.description || "(no description)",
        },
        { label: "Time", value: ({ seconds }) => hours(seconds) },
      ],
      rows: entries,
      key: (entry) => entry.id,
      order: (a, b) => a.start - b.start,
      empty: "No time was tracked for this client in this period.",
    })}
    <p>
      Total:
      ${hours(total)}${
        entries.some(({ seconds }) => seconds % 60) &&
        ". Each line is rounded on its own, so the lines can add up to a little more or less than the total."
      }
    </p>
    ${form({
      id: "decision",
      action: ctx.request.path,
      fields: decisionFields,
      submit: "Send the decision",
      values: {},
    })}`;
};
export default handler;
