# Send a message from a job

`ctx.deliver` stores the exact text of a message before the first send, sends the same text again only when that is safe, signs it and follows `Retry-After`. A call sends at most once and never waits, so call it in a scheduled job for each message that is not final. Note each result and go on with the next message: one receiver that refuses must not keep the others from theirs. Go through all messages in each run: one that was delivered costs nothing. With D1, one run sends about 280 messages, and the next check of the schedules goes on with the others.

One question has no technical answer. When the answer of the receiver is lost, it may have the message or not. `send-again` can bring a message twice, and `leave` can lose one. Ask the requester, and record the answer as the decision `delivery.lostAnswer`. `npm run spec:check -- --strict` reports `E_DELIVERY_UNDECIDED` without it, and `npm run ready` also while it is `open`. The check reports `E_DELIVERY_UNSCHEDULED` when neither a job with `every` nor `reconciled` of a projection sends or starts the job that does.

```ts
import { listAll } from "@apet97/clockify-addon-sdk/define";
import type { JobHandler } from "../generated/handlers.js";

type Summary = { day: string; people: number; done?: boolean };
const DAY_MS = 86_400_000;

const handler: JobHandler<"jobs.summary"> = async (ctx) => {
  const day = new Date(ctx.now()).toISOString().slice(0, 10);
  // The first run of a day stores its message. The key makes a second one impossible.
  if (!(await ctx.storage.get("summaries", day))) {
    const people = (await listAll(ctx.clockify.users.list)).length;
    const summary: Summary = { day, people };
    await ctx.storage.put("summaries", day, summary, { expectedRevision: 0 });
  }
  const { MAIL_API_KEY, MAIL_TO } = ctx.outside.mail.variables;
  const address = await ctx.secrets.get("hook");
  // Every run goes through the messages that are not final, so one that had to wait still arrives.
  const { items } = await ctx.storage.list<Summary>("summaries", {
    after: new Date(ctx.now() - 30 * DAY_MS).toISOString().slice(0, 10),
  });
  for (const { value } of items) {
    if (value.done) continue;
    const id = "summary-" + value.day;
    const text = `${value.people} people on ${value.day}`;
    // A path continues the declared address: MAIL_API_URL + "/messages".
    const results = [
      await ctx.deliver("mail", {
        id,
        to: "/messages",
        headers: { authorization: `Bearer ${MAIL_API_KEY}` },
        body: { to: MAIL_TO, text },
      }),
    ];
    // A typed address is given whole, as it is saved now.
    if (address)
      results.push(
        await ctx.deliver("hook", { id, to: address, body: { text } }),
      );
    if (results.every(({ status }) => status !== "waiting"))
      await ctx.storage.put("summaries", value.day, { ...value, done: true });
  }
};
export default handler;
```

| Result | What it means | What to do |
| --- | --- | --- |
| `delivered` | The receiver answered 2xx, whatever happened to the body after that. With `readAnswer`, the body says that the service took the message. | Final. |
| `refused` | The receiver refused this message, for example with 422, or `readAnswer` said so. It does not have it. | Final. Show `reason`. A higher `attempt` starts over with a new body. |
| `waiting`, `until` is a time | A 429, nobody listens at the address, or `later` from `readAnswer`. With `send-again` also after a lost answer. | Keep the message. A later run calls `ctx.deliver` for it again. |
| `waiting`, `until` is `null` | The address or its credentials are wrong, for example 401, 404 or a redirect, or the limit of sends is reached. With `send-again` also a repeat that the receiver refused. | Keep the message and show `reason`. It goes out when its address changes, or when a person asks for it and you raise `attempt`. |
| `unknown` | The answer was lost: a 5xx, a broken connection, no answer in 10 seconds, or the process stopped. Or `readAnswer` could not read a 2xx answer. The receiver may have the message. | Show it. With `readBack`, a later call asks the service again. When the service cannot be asked, it is final with `leave`, and with `send-again` a higher `attempt` sends it again. |

The fields of a message:

- `id`: The ID of the message: 1 to 200 visible ASCII characters, the same in every call for this message. Each send carries it in the `idempotency-key` header, so a receiver can drop a repeat. The same ID for another service is another message.
- `to`: Where to send it, as in `ctx.outside.<id>.fetch()`: the address that a person typed, or a path that continues the declared address (`""` is the address itself). Read a typed address again for each call, so that a corrected one counts.
- `body`: The body, sent as JSON. The first call stores its exact text, and each send posts that text, whatever a later call gives.
- `headers`: More request headers, such as `authorization`.
- `sign`: Sign each send: `header` carries `t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">`.
- `readBack`: Where the service tells whether it has the message, written as `to`. It must answer 200 when it has the message, and 404 when it never accepted it and will not accept it later. After a lost answer the add-on asks there before it decides anything. When the address of `to` changed since the send, the add-on does not ask: another receiver cannot say what the first one has.
- `readAnswer`: What a 2xx answer means, from its parsed JSON body. Give it for a service that answers 200 for a failure too and names the failure in the body, as the Slack Web API does with `"ok": false`. Without it, each 2xx answer counts as `delivered`. `refused` ends the message. `later` lets a later run send it again, up to `maxSends`. When the body does not tell whether the service has the message, throw: the message is then `unknown`, and `onError` gets the error. It is `unknown` too when the body breaks off, is not JSON or has more than 1 MiB.
- `maxSends`: The most sends to one address. 10 when omitted.
- `attempt`: A person's decision to try a message again: a higher number than before. It starts over a message that the receiver does not have, with the body of this call. With `send-again` it also starts over a message that may have arrived, with the stored body. It never repeats a delivered message, nor a lost answer that the spec leaves.

## A service that answers 200 for a failure

The kit judges an answer by its status. Some services answer 200 for a failure too and name it in the body: the Slack Web API with `"ok": false`, and a GraphQL API with `errors`. Without `readAnswer` such an answer counts as `delivered`: nobody gets the message, and nothing says so. `npm run verify` rejects a message to the Slack Web API without it (`E_ANSWER_UNREAD`). For another service, read in its documentation how it answers a failure.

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

In the loop of the job above, the message to Slack is:

```ts
// The action that saves the token writes this record after it, so each save raises the revision.
const slack = await ctx.storage.get<{ channel: string }>("settings", "slack");
const token = await ctx.secrets.get("slackToken");
if (slack && token)
  results.push(
    await ctx.deliver("slack", {
      id,
      to: "chat.postMessage",
      headers: { authorization: `Bearer ${token}` },
      // The ID of a channel. The ID of a person sends a direct message.
      body: { channel: slack.value.channel, text },
      // After a save, a message that waits goes out in the next run.
      attempt: slack.revision,
      readAnswer: slackAnswer,
    }),
  );
```

Slack documents no way to drop a repeated message, so with `send-again` a lost answer can bring it twice. An action that calls such a service with `ctx.outside.<id>.fetch()` reads the body itself, because `ok` of a `Response` is true for each 2xx answer.
