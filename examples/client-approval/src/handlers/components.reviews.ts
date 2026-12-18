import { text } from "@apet97/clockify-addon-sdk/define";
import { form, list, table } from "@apet97/clockify-addon-sdk/ui/blocks";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import type { ComponentHandler } from "../generated/handlers.js";
import { page } from "../generated/pages.js";
import { moment, period } from "../lib/format.js";
import {
  assertNever,
  current,
  database,
  expired,
  NOT_APPLIED,
  tally,
  trail,
  type Audited,
  type Current,
} from "../lib/reviews.js";

function describe({ event, detail, review }: Audited) {
  const about = `${review.clientName}, ${review.ownerName}, ${period(review)}`;
  switch (event) {
    case "prepared":
      return `${about}: prepared a link for ${review.approver}.`;
    case "viewed":
      return `${about}: ${review.approver} opened the link.`;
    case "approved":
      return `${about}: ${review.approver} approved${detail ? `: ${detail}` : "."}`;
    case "rejected":
      return `${about}: ${review.approver} rejected: ${detail}`;
    case "waiting":
      return `${about}: ${detail}.`;
    case "stopped":
      return `${about}: the review ended because ${detail} rejected the timesheet.`;
    case "applied":
      return `${about}: the decision is applied in Clockify.`;
    case "not-applied":
      return `${about}: the decision is not applied: ${detail}`;
    case "changed":
      return `${about}: the entries changed after the decision.`;
    case "renewed":
      return `${about}: a manager made a new link (user ${detail}).`;
    case "closed":
      return `${about}: The request is ${detail}.`;
    case "superseded":
      return `${about}: a newer submission replaced this one.`;
    default:
      return assertNever(event);
  }
}

const handler: ComponentHandler<"components.reviews"> = async (ctx) => {
  const db = database(ctx.db);
  const zone =
    typeof ctx.claims.timezone === "string" ? ctx.claims.timezone : "UTC";
  const when = (at: number) => moment(at, zone);
  const now = Date.now();
  const [reviews, events] = await Promise.all([
    current(db, ctx.workspaceId),
    trail(db, ctx.workspaceId),
  ]);
  function status(review: Current) {
    switch (review.phase) {
      case "open":
        return expired(review, now)
          ? `The link expired on ${when(review.expiresAt)}.`
          : `Waiting for ${review.approver}. The link works until ${when(review.expiresAt)}.`;
      case "decided":
      case "changed": {
        const verdict = `${review.decision === "approved" ? "Approved" : "Rejected"} by ${review.approver} on ${when(review.decidedAt)}`;
        const note = review.note ? ` Note: ${review.note}` : "";
        if (review.phase === "changed")
          return `${verdict}, but the entries changed after that. Renew the link to ask again.${note}`;
        return review.outcome === "waiting"
          ? `${verdict}. ${tally(reviews.filter(({ requestId }) => requestId === review.requestId))}.${note}`
          : `${verdict}. Decision recorded, not applied: ${NOT_APPLIED[review.outcome]}${note}`;
      }
      default:
        return assertNever(review);
    }
  }
  const links = await Promise.all(
    reviews
      .filter((review) => review.phase === "open" && !expired(review, now))
      .map(async (review) =>
        text({
          id: `link-${review.reviewId}`,
          name: `${review.clientName}: ${review.approver}`,
          value: await ctx.links.url("review", {
            subject: review.subject,
            expiresIn: Math.floor((review.expiresAt - now) / 1000),
          }),
          description: `For ${review.ownerName}, ${period(review)}. It works once, until ${when(review.expiresAt)}.`,
          readOnly: true,
          copyable: true,
        }),
      ),
  );
  return defineComponent({
    ...page("components.reviews"),
    body: [
      "Copy each link and send it to its approver yourself. The add-on sends no messages. A link works once. The add-on approves a request in Clockify when the approvers of all its clients approve, and rejects it at the first rejection.",
      table({
        caption: "Client reviews",
        columns: [
          {
            label: "Person",
            value: (review) => review.ownerName,
            rowHeader: true,
          },
          { label: "Period", value: (review) => period(review) },
          { label: "Client", value: (review) => review.clientName },
          { label: "Status", value: status },
        ],
        rows: reviews,
        key: (review) => review.reviewId,
        order: (a, b) =>
          b.periodStart - a.periodStart ||
          a.ownerName.localeCompare(b.ownerName) ||
          a.clientName.localeCompare(b.clientName),
        empty: "No submitted timesheet waits for a client.",
      }),
      form({
        id: "links",
        action: "/actions/renew",
        fields: links,
        submit: "Renew expired and changed links",
      }),
      list({
        label: "Audit trail",
        items: events,
        key: (event) => event.auditId,
        order: (a, b) => b.at - a.at,
        empty: "Nothing happened yet.",
        value: (event) => `${when(event.at)}: ${describe(event)}`,
      }),
    ],
  })(ctx);
};
export default handler;
