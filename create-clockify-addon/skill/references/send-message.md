# Send a message from a job

`ctx.deliver` stores the exact text of a message before the first send, sends the same text again only when that is safe, signs it and follows `Retry-After`. A call sends at most once and never waits. So call it in a scheduled job for each message that is not final. Read the message and its address again directly before each call: a person can change them while the job sends. Note each result and go on: a refusal or an error at one message must not stop the others. Go through all messages in each run: a delivered one is not sent again. With D1, one run of the job below sends about 140 messages, and the next schedule check goes on with the rest.

Make the `id` of a message from the record that it is about, or store it with the record: the same message has the same ID in each call. `npm run spec:check -- --strict` reports an ID with the time or a random part (`E_MESSAGE_ID`), because each call then brings a new message, and a result that the code drops (`E_RESULT_UNREAD`).

**Ask the requester one question.** When the answer of the receiver is lost, it may or may not have the message. `send-again` can bring a message twice, and `leave` can lose one. Record the answer as the decision `delivery.lostAnswer`. Without it, `npm run spec:check -- --strict` reports `E_DELIVERY_UNDECIDED`, and `npm run ready` too while it is `open`. `E_DELIVERY_UNSCHEDULED` means that no job with `every` and no `reconciled` of a projection sends or starts the job that does.

```ts
import {
  forEachRecord,
  listAll,
  type DeliveryResult,
} from "@apet97/clockify-addon-sdk/define";
import type { JobHandler } from "../generated/handlers.js";

/** One record for each message. `result` is what ctx.deliver said last: show its reason on a page. */
type Message = {
  service: "mail" | "hook";
  text: string;
  result?: DeliveryResult;
};
const DAY_MS = 86_400_000;

const handler: JobHandler<"jobs.summary"> = async (ctx) => {
  const day = new Date(ctx.now()).toISOString().slice(0, 10);
  // The first run of a day stores its messages, and the mail last: when it is there, all are.
  if (!(await ctx.storage.get("messages", day + "-mail"))) {
    const people = (await listAll(ctx.clockify.users.list)).length;
    const text = `${people} people on ${day}`;
    if (await ctx.secrets.get("hook"))
      await ctx.storage.put("messages", day + "-hook", {
        service: "hook",
        text,
      });
    await ctx.storage.put("messages", day + "-mail", { service: "mail", text });
  }
  // Every run goes through the messages that are not final, so one that had to wait still arrives.
  const open: string[] = [];
  let after = new Date(ctx.now() - 30 * DAY_MS).toISOString().slice(0, 10);
  // list gives 100 messages at a time, so read until no more follow.
  for (;;) {
    const page = await ctx.storage.list<Message>("messages", { after });
    for (const { key, value } of page.items)
      if (!value.result || value.result.status === "waiting") open.push(key);
    if (!page.next) break;
    after = page.next;
  }
  // An error at one message does not stop the others.
  await forEachRecord(open, async (key) => {
    // A person can change the message or the address while the job sends, so each send reads both again.
    const message = await ctx.storage.get<Message>("messages", key);
    if (!message) return;
    const { service, text } = message.value;
    const id = "summary-" + key;
    const { MAIL_API_KEY, MAIL_TO } = ctx.outside.mail.variables;
    const address = await ctx.secrets.get("hook");
    let sent: DeliveryResult | undefined;
    if (service === "mail")
      // A path continues the declared address: MAIL_API_URL + "/messages". "" adds nothing.
      sent = await ctx.deliver("mail", {
        id,
        to: "/messages",
        headers: { authorization: `Bearer ${MAIL_API_KEY}` },
        body: { to: MAIL_TO, text },
      });
    else if (address)
      // A typed address is given whole, as it is saved now.
      sent = await ctx.deliver("hook", { id, to: address, body: { text } });
    if (sent)
      await ctx.storage.put(
        "messages",
        key,
        { ...message.value, result: sent },
        { expectedRevision: message.revision },
      );
  });
};
export default handler;
```

| Result | What it means | What to do |
| --- | --- | --- |
| `delivered` | The receiver answered 2xx, whatever happened to the body after that. With `readAnswer`, the body says that the service took the message. | Final. |
| `refused` | The receiver refused this message, for example with 422, or `readAnswer` said so, or the message has more than 1 MiB. The receiver does not have it. | Final. Show `reason`. A higher `attempt` starts over with a new body. |
| `waiting`, `until` is a time | A 429, nobody listens at the address, or `later` from `readAnswer`. Or the address or its credentials are wrong now, for example 401, 404 or a redirect. With `send-again` also after a lost answer. | Keep the message and show `reason`. A later run calls `ctx.deliver` for it again. A changed address or a higher `attempt` sends it at once. |
| `waiting`, `until` is `null` | The limit of sends is reached, or the address that a person typed is not allowed. With `send-again` also a repeat that the receiver refused. | Keep the message and show `reason`. It goes out when its address changes, or when a person asks for it and you raise `attempt`. |
| `unknown` | The answer was lost: a 5xx, a broken connection, no answer in 10 seconds, or the process stopped. Or `readAnswer` could not read a 2xx answer. The receiver may have the message. | Show it. With `readBack`, a later call asks the service again. When the service cannot be asked, it is final with `leave`, and with `send-again` a higher `attempt` sends it again. When a person looked there and it is missing, a higher `attempt` with `notReceived: true` sends it once more, also with `leave`: give the page a button for that. |

The fields of a message:

- `id`: The ID of the message: 1 to 200 visible ASCII characters, the same in every call for this message. Each send carries it in the `idempotency-key` header, so a receiver can drop a repeat. The same ID for another service is another message.
- `to`: Where to send it, as in `ctx.outside.<id>.fetch()`: the address that a person typed, or a path that continues the declared address (`""` is the address itself). Read a typed address again for each call, so that a corrected one counts.
- `body`: The body, sent as JSON of at most 1 MiB: a larger message is `refused`. The first call stores its exact text, and each send posts that text, whatever a later call gives.
- `headers`: More request headers, such as `authorization`.
- `sign`: Sign each send: `header` carries `t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">`.
- `readBack`: Where the service tells whether it has the message, written as `to`. It must answer 200 when it has the message, and 404 when it never accepted it and will not accept it later. After a lost answer the add-on asks there before it decides anything. When the address of `to` changed since the send, the add-on does not ask: another receiver cannot say what the first one has.
- `readAnswer`: What a 2xx answer means, from its parsed JSON body. Give it for a service that answers 200 for a failure too and names the failure in the body, as the Slack Web API does with `"ok": false`. Without it, each 2xx answer counts as `delivered`. `refused` ends the message. `later` lets a later run send it again, up to `maxSends`. When the body does not tell whether the service has the message, throw: the message is then `unknown`, and `onError` gets the error. It is `unknown` too when the body breaks off, is not JSON or has more than 1 MiB.
- `maxSends`: The most sends to one address. 10 when omitted.
- `attempt`: A person's decision to try a message again: a higher number than before. It starts over a message that the receiver does not have, with the body of this call. With `send-again` it also starts over a message that may have arrived, with the stored body. It never repeats a delivered message. A lost answer that the spec leaves needs `notReceived` too. It also ends the wait that the receiver asked for when it got this message, with a 429 for example, because the person can know that the receiver answers again. If it does not, its next answer starts a new wait.
- `notReceived`: A person looked at the receiver and says that it does not have the message. With a higher `attempt` than before, an `unknown` message then goes out once more with its stored body and ID, also with `leave`. Never set it because of an HTTP status such as 503: the receiver can have the message then. When the address has a `readBack`, the receiver answers instead.

The kit judges an answer by its status. When the service answers 200 for a failure too, as the Slack Web API and a GraphQL API do, read `slack-message.md`.
