import {
  FormError,
  parseForm,
  secret,
} from "@apet97/clockify-addon-sdk/ui/blocks";
import type { ActionHandler } from "../generated/handlers.js";

const fields = [secret({ id: "hook", name: "Webhook address", set: false })];

const handler: ActionHandler<"components.panel.actions.connect"> = async (
  ctx,
) => {
  const change = parseForm(fields, ctx.body).hook;
  if (change.kind === "keep") return { message: "Nothing changed." };
  if (change.kind === "clear") {
    await ctx.secrets.delete("hook");
    return { message: "Removed." };
  }
  const { hook } = ctx.outside;
  const address = change.secret.trim();
  // Tell the person who types an address why the add-on does not call it.
  const problem = hook.problem(address);
  if (problem) throw new FormError({ hook: problem });
  // The person waits for this answer, so the add-on calls the service itself.
  const answer = await hook
    .fetch(address, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "The summary comes here." }),
    })
    .catch(() => undefined);
  await answer?.body?.cancel();
  if (!answer?.ok)
    throw new FormError({ hook: "The address did not accept a test message." });
  await ctx.secrets.put("hook", address);
  return { message: "Saved." };
};
export default handler;
