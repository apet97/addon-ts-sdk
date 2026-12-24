import type { DeliveryAnswer } from "@apet97/clockify-addon-sdk/define";
import type { Context } from "../generated/context.js";
import type { Reminder } from "./store.js";

type Slack = Context["actions.connect"]["outside"]["slack"];

/** The name of the bot token in `ctx.secrets`. */
export const TOKEN = "slackToken";

/** The bot scopes that the add-on needs: to find a person by the email address, and to write to them. */
export const SCOPES = ["chat:write", "users:read", "users:read.email"];

/** What Slack says in the body. It answers 200 for a failure too. */
interface Answer {
  readonly ok?: boolean;
  readonly error?: string;
  readonly user?: { readonly id?: string };
  /** The scopes of the token, which Slack names in a header. */
  readonly scopes?: readonly string[];
}

/** Ask Slack one thing. A failure comes back as `error`, whatever went wrong. */
export async function ask(
  slack: Slack,
  token: string,
  path: string,
): Promise<Answer> {
  try {
    const response = await slack.fetch(path, {
      headers: { authorization: `Bearer ${token}` },
    });
    const scopes = response.headers.get("x-oauth-scopes")?.split(/, */);
    if (response.ok)
      return {
        ...((await response.json()) as Answer),
        ...(scopes && { scopes }),
      };
    await response.body?.cancel();
    return { ok: false, error: `HTTP ${response.status}` };
  } catch {
    return { ok: false, error: "nothing that the add-on can read" };
  }
}

/** What Slack's answer to a message means. */
function messageAnswer(answer: unknown): DeliveryAnswer {
  const { ok, error = "no code" } = answer as Answer;
  if (ok) return "accepted";
  const reason = `Slack answered ${error}.`;
  // Slack can answer these after it posted the message, so nobody knows whether it is there.
  if (error === "internal_error" || error === "fatal_error")
    throw new Error(reason);
  // With each other code, also an unknown one, Slack does not have the message. A repeat brings nobody two.
  return { later: reason };
}

/** Send one reminder as a direct message to the Slack account with the person's email address, and say what came of it. */
export async function sendReminder(
  ctx: Pick<Context["jobs.remind"], "deliver" | "outside">,
  /** The token, and how often an admin saved one: after a save, a message that waits goes out in the next run. */
  { token, saves }: { readonly token: string; readonly saves: number },
  {
    id,
    email,
    text,
  }: { readonly id: string; readonly email: string; readonly text: string },
): Promise<Pick<Reminder, "outcome" | "reason">> {
  const waiting = (reason: string) =>
    ({ outcome: "waiting", reason: `Not sent to Slack. ${reason}` }) as const;
  const path = `/users.lookupByEmail?email=${encodeURIComponent(email)}`;
  const { error, user } = await ask(ctx.outside.slack, token, path);
  if (!user?.id)
    return waiting(
      error === "users_not_found"
        ? "It has no account with this email address."
        : `Slack answered ${error}.`,
    );
  const result = await ctx.deliver("slack", {
    id,
    to: "chat.postMessage",
    headers: { authorization: `Bearer ${token}` },
    body: { channel: user.id, text },
    attempt: saves,
    readAnswer: messageAnswer,
  });
  if (result.status === "delivered") return { outcome: "sent", reason: "" };
  if (result.status === "unknown")
    return {
      outcome: "unknown",
      reason: `Perhaps not sent to Slack. ${result.reason}`,
    };
  return waiting(result.reason);
}
