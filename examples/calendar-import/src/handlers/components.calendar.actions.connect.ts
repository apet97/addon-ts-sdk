import {
  FormError,
  parseForm,
  secret,
} from "@apet97/clockify-addon-sdk/ui/blocks";
import type { ActionHandler } from "../generated/handlers.js";
import { CalendarProblem } from "../lib/ics.js";
import { fetchCalendar } from "../lib/events.js";
import { addPerson, addressOf, ownerOf, removePerson } from "../lib/store.js";

const FIELDS = [
  secret({ id: "address", name: "Private iCal address", set: false }),
];

const handler: ActionHandler<"components.calendar.actions.connect"> = async (
  ctx,
) => {
  const change = parseForm(FIELDS, ctx.body).address;
  const owner = ownerOf(ctx);
  if (change.kind === "keep") return { message: "Nothing changed." };
  if (change.kind === "clear") {
    await ctx.secrets.delete(addressOf(ctx.userId));
    await removePerson(owner);
    return {
      message: "Your calendar is disconnected. Your entries stay in Clockify.",
    };
  }
  // Calendar programs show the same address with webcal, which means https.
  const address = change.secret.trim().replace(/^webcals?:/i, "https:");
  const problem = ctx.outside.calendar.problem(address);
  if (problem) throw new FormError({ address: problem });
  try {
    await fetchCalendar(ctx, address, "UTC");
  } catch (error) {
    if (error instanceof CalendarProblem)
      throw new FormError({ address: error.message });
    throw error;
  }
  await ctx.secrets.put(addressOf(ctx.userId), address);
  await addPerson(owner);
  const { status } = await ctx.jobs.start("workdays", {
    subjectId: `workdays-${ctx.userId}`,
    data: { userId: ctx.userId },
  });
  return {
    message:
      status === "started"
        ? "Your calendar is connected."
        : "Your calendar is connected. The add-on reads your working day within an hour.",
  };
};
export default handler;
