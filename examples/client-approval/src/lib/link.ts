import {
  dropdown,
  httpResponse,
  text,
} from "@apet97/clockify-addon-sdk/define";
import type { Context } from "../generated/context.js";
import { digest, entriesOf } from "./requests.js";
import { bySubject, database, sync } from "./reviews.js";

/** The longest note of a decision. */
export const MAX_NOTE_LENGTH = 2_000;

/** The fields of the decision form on the link page. */
export const decisionFields = [
  dropdown({
    id: "decision",
    name: "Decision",
    allowedValues: ["Approve", "Reject"],
    value: "",
    required: true,
  }),
  {
    ...text({
      id: "note",
      name: "Note",
      value: "",
      description: `Required when you reject. At most ${MAX_NOTE_LENGTH} characters. The managers of the workspace see it.`,
    }),
    multiline: true,
  },
];

/** The answer to a link that no longer works. The page script asks for a new link. */
export function gone() {
  return httpResponse({ status: 401 });
}

/**
 * The open review that a link opens, with the client's entries as Clockify has them now, and whether some time of
 * the timesheet has no approver. Undefined when the link no longer works: it was used, renewed or stopped, or a
 * newer submission or Clockify ended it. The SDK refuses an expired link before the handler runs.
 */
export async function opened(ctx: Context["links.review"]) {
  const db = database(ctx.db);
  const found = await bySubject(db, ctx.workspaceId, ctx.subject);
  if (found?.phase !== "open") return undefined;
  const synced = await sync(ctx, found.requestId, "unlisted");
  if (!synced) return undefined;
  const review = await bySubject(db, ctx.workspaceId, ctx.subject);
  if (review?.phase !== "open") return undefined;
  const entries = entriesOf(synced.submission, review.clientId);
  return {
    db,
    review,
    entries,
    seen: digest(entries),
    partial: synced.partial,
  };
}
