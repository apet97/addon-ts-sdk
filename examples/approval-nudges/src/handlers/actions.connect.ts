import { FormError, parseForm } from "@apet97/clockify-addon-sdk/ui/blocks";
import type { ActionHandler } from "../generated/handlers.js";
import { slackFields } from "../lib/forms.js";
import { ask, TOKEN } from "../lib/slack.js";

const handler: ActionHandler<"actions.connect"> = async (ctx) => {
  const change = parseForm(slackFields(true), ctx.body).token;
  if (change.kind === "keep") return { message: "Nothing changed." };
  if (change.kind === "clear") {
    await ctx.secrets.delete(TOKEN);
    return { message: "Slack is not connected any more." };
  }
  const token = change.secret.trim();
  const { ok, error } = await ask(ctx.outside.slack, token, "/auth.test");
  if (!ok) throw new FormError({ token: `Slack answered ${error}.` });
  await ctx.secrets.put(TOKEN, token);
  // The job reads how often this record was saved: see `saves` there.
  await ctx.storage.put("slack", "saved", { at: ctx.now() });
  return { message: "Slack is connected." };
};
export default handler;
