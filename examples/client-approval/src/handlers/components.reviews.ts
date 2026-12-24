import {
  text,
  userNames,
  viewerCalendar,
} from "@apet97/clockify-addon-sdk/define";
import {
  form,
  list,
  rowPart,
  table,
} from "@apet97/clockify-addon-sdk/ui/blocks";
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
  trailLength,
  type AuditEvent,
  type Current,
} from "../lib/reviews.js";

interface Said {
  readonly approver: string;
  readonly detail: string;
  /** The name of each person, by user ID. */
  readonly names: ReadonlyMap<string, string>;
}

const SAID: Readonly<Record<AuditEvent, (said: Said) => string>> = {
  prepared: ({ approver }) => `prepared a link for ${approver}.`,
  viewed: ({ approver }) => `${approver} opened the link.`,
  approved: ({ approver, detail }) =>
    `${approver} approved${detail ? `: ${detail}` : "."}`,
  rejected: ({ approver, detail }) => `${approver} rejected: ${detail}`,
  waiting: ({ detail }) => `${detail}.`,
  stopped: ({ detail }) =>
    `the review ended because ${detail} rejected the timesheet.`,
  removed: () =>
    "the review ended because the timesheet has no time for this client.",
  applied: () => "the decision is applied in Clockify.",
  "not-applied": ({ detail }) => `the decision is not applied: ${detail}`,
  changed: () => "the entries changed after the decision.",
  renewed: ({ detail, names }) =>
    `${names.get(detail) ?? "Someone who left the workspace"} made a new link.`,
  closed: ({ detail }) => `The request is ${detail}.`,
  superseded: () => "a newer submission replaced this one.",
};

/** The newest period first, then by person and client. The table and the links have this order. */
const inOrder = (a: Current, b: Current) =>
  b.periodStart - a.periodStart ||
  a.ownerName.localeCompare(b.ownerName) ||
  a.clientName.localeCompare(b.clientName);

const handler: ComponentHandler<"components.reviews"> = async (ctx) => {
  const db = database(ctx.db);
  const { timeZone } = await viewerCalendar(ctx.clockify, ctx.claims);
  const when = (at: number) => moment(at, timeZone);
  const now = ctx.now();
  const part = rowPart(ctx.request.query, { name: "events" });
  const [reviews, events, total] = await Promise.all([
    current(db, ctx.workspaceId),
    trail(db, ctx.workspaceId, part),
    trailLength(db, ctx.workspaceId),
  ]);
  // Only a renewal keeps a user ID.
  const names = events.some(({ event }) => event === "renewed")
    ? await userNames(ctx.clockify)
    : new Map<string, string>();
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
      .sort(inOrder)
      .map(async (review) =>
        text({
          id: `link-${review.reviewId}`,
          name: `${review.clientName}: ${review.approver}`,
          value: await ctx.links.url("review", {
            subject: review.subject,
            expiresIn: Math.floor((review.expiresAt - now) / 1000),
          }),
          description: `${period(review)}, for ${review.ownerName}. It works once, until ${when(review.expiresAt)}.`,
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
        order: inOrder,
        empty: "No submitted timesheet waits for a client.",
      }),
      form({
        id: "links",
        action: "/actions/renew",
        fields: links,
        submit: "Renew expired and changed links",
        values: {},
      }),
      list({
        label: "Audit trail",
        items: events,
        key: (event) => event.auditId,
        total,
        part,
        empty: "Nothing happened yet.",
        value: ({ at, event, detail, review }) =>
          `${when(at)}: ${period(review)}, ${review.clientName}, ${review.ownerName}: ${SAID[event]({ approver: review.approver, detail, names })}`,
      }),
    ],
  })(ctx);
};
export default handler;
