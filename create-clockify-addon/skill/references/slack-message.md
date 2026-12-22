# Send to a service that answers 200 for a failure

Some services answer 200 for a failure too and name it in the body: the Slack Web API with `"ok": false`, a GraphQL API with `errors`. Without `readAnswer`, such an answer counts as `delivered`: nobody gets the message, and nothing says so. `npm run verify` rejects a message to the Slack Web API without it (`E_ANSWER_UNREAD`). For another service, read in its documentation how it answers a failure.

A direct message in Slack goes only through this API. Declare `"slack": { "address": { "url": "https://slack.com/api" }, "sends": ["…"] }`, and keep the token of the Slack app in `ctx.secrets`. This function says what an answer means:

```ts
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
```

In the loop of the job in `send-message.md`, the message to Slack is:

```ts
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
```

Slack documents no way to drop a repeated message, so with `send-again` a lost answer can bring it twice. An action that calls such a service with `ctx.outside.<id>.fetch()` reads the body itself, because `ok` of a `Response` is true for each 2xx answer.
