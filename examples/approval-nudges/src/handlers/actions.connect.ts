import { FormError, parseForm } from "@apet97/clockify-addon-sdk/ui/blocks";
import type { ActionHandler } from "../generated/handlers.js";
import { slackFields } from "../lib/forms.js";
import { ask, SCOPES, TOKEN } from "../lib/slack.js";

const handler: ActionHandler<"actions.connect"> = async (ctx) => {
  const change = parseForm(slackFields(true), ctx.body).token;
  if (change.kind === "keep") return { message: "Nothing changed." };
  if (change.kind === "clear") {
    await ctx.secrets.delete(TOKEN);
    return { message: "Slack is not connected any more." };
  }
  const token = change.secret.trim();
  const {
    ok,
    error,
    scopes = SCOPES,
  } = await ask(ctx.outside.slack, token, "/auth.test");
  if (!ok) throw new FormError({ token: `Slack answered ${error}.` });
  // Slack takes a token without these scopes here, and refuses each reminder later.
  const missing = SCOPES.filter((scope) => !scopes.includes(scope));
  if (missing.length)
    throw new FormError({
      token: `The Slack app lacks the bot scope ${missing.join(" and ")}. Add it in Slack, install the app again and save its token.`,
    });
  await ctx.secrets.put(TOKEN, token);
  // The job reads how often this record was saved: see `saves` there.
  await ctx.storage.put("slack", "saved", { at: ctx.now() });
  return { message: "Slack is connected." };
};
export default handler;
