import { FormError, parseForm } from "@apet97/clockify-addon-sdk/ui/blocks";
import { policy } from "@apet97/clockify115-sdk/behavior";
import type { LinkSubmitHandler } from "../generated/handlers.js";
import { decisionFields, gone, MAX_NOTE_LENGTH, opened } from "../lib/link.js";
import { apply } from "../lib/requests.js";
import { assertNever, decide, settle, waiting } from "../lib/reviews.js";

const handler: LinkSubmitHandler<"links.review.submit"> = async (ctx) => {
  // A resend after Clockify's own 429 must not outlive the add-on's attempt limit (addon.deadline).
  // raw-clock: the Clockify SDK compares this deadline with the real clock
  const deadline = Date.now() + policy.addon.deadline;
  const values = parseForm(decisionFields, ctx.body);
  const note = values.note.trim();
  const decision = values.decision === "Approve" ? "approved" : "rejected";
  if (decision === "rejected" && !note)
    throw new FormError({ note: "Enter the reason for the rejection." });
  if (note.length > MAX_NOTE_LENGTH)
    throw new FormError({
      note: `Enter at most ${MAX_NOTE_LENGTH} characters.`,
    });
  const found = await opened(ctx);
  if (!found) return gone();
  if (found.review.viewed !== found.seen)
    throw new FormError({
      decision:
        "The entries changed after you opened this page. Reload the page and check them again.",
    });
  const { db, review } = found;
  const recorded = await decide(db, ctx.workspaceId, ctx.now(), review, {
    decision,
    note,
    digest: found.seen,
  });
  switch (recorded) {
    case "gone":
      return gone();
    case "waiting":
      await waiting(db, ctx.workspaceId, ctx.now(), review);
      break;
    case "complete": {
      const state = decision === "approved" ? "APPROVED" : "REJECTED";
      const result = found.partial
        ? "partial"
        : await apply(ctx.clockify, review.requestId, state, note, deadline);
      await settle(
        db,
        ctx.workspaceId,
        ctx.now(),
        review.requestId,
        state,
        result,
      );
      if (result === "applied") break;
      const taken = decision === "approved" ? "approval" : "rejection";
      const but =
        result === "unconfirmed"
          ? "Clockify has not confirmed it"
          : "it is not applied in Clockify";
      return {
        message: `Your ${taken} is recorded, but ${but}. The managers of the workspace see this. You can close this page.`,
      };
    }
    default:
      return assertNever(recorded);
  }
  return { message: `You ${decision} the timesheet. You can close this page.` };
};
export default handler;
