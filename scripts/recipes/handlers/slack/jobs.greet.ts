import type {
  DeliveryAnswer,
  DeliveryResult,
} from "@apet97/clockify-addon-sdk/define";
import type { JobHandler } from "../generated/handlers.js";

// #region answer
const slackAnswer = (answer: unknown): DeliveryAnswer => {
  const { ok, error = "no code" } = answer as { ok?: boolean; error?: string };
  if (ok) return "accepted";
  const reason = `Slack answered ${error}.`;
  // Slack can answer these after it posted the message, so nobody knows whether it is there.
  if (error === "internal_error" || error === "fatal_error")
    throw new Error(reason);
  // With each other code Slack does not have the message. A code about the text is about this message. The rest can
  // end: a fault of Slack, or a wrong token, channel or right of the app.
  return /text|msg|blocks/.test(error)
    ? { refused: reason }
    : { later: reason };
};
// #endregion

const handler: JobHandler<"jobs.greet"> = async (ctx) => {
  const id = "greeting-" + new Date(ctx.now()).toISOString().slice(0, 10);
  const text = "Good morning";
  let sent: DeliveryResult | undefined;
  // #region message
  // The action that saves the token writes this record after it, so each save raises the revision.
  const slack = await ctx.storage.get<{ channel: string }>("settings", "slack");
  const token = await ctx.secrets.get("slackToken");
  if (slack && token)
    sent = await ctx.deliver("slack", {
      id,
      to: "chat.postMessage",
      headers: { authorization: `Bearer ${token}` },
      // The ID of a channel. The ID of a person sends a direct message.
      body: { channel: slack.value.channel, text },
      // After a save, a message that waits goes out in the next run.
      attempt: slack.revision,
      readAnswer: slackAnswer,
    });
  // #endregion
  return sent;
};
export default handler;
