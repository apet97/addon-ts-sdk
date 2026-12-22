# Send to a service outside Clockify

Send each message with `ctx.deliver` from a job. `npm run spec:check` reports a request that you send with `fetch` yourself as `E_RAW_SEND`. Write `// raw-send: <reason>` above the call only when the add-on needs the answer of the service and a repeat does no harm. The kit stores the exact text of a message before the first send, sends the same text again only when that is safe, signs it, follows `Retry-After`, never follows a redirect and sends only to https addresses on public hosts. A call sends at most once and never waits.

One question has no technical answer. When the answer of the receiver is lost, it may have the message or not. `send-again` can bring a message twice, and `leave` can lose one. Ask the requester, and record the answer as the decision `delivery.lostAnswer`. `npm run spec:check -- --strict` reports `E_DELIVERY_UNDECIDED` without it, and `E_DELIVERY_UNSCHEDULED` when no job with `every` sends or starts the job that does.

```json
{
  "jobs": {
    "summary": {
      "every": "hour",
      "uses": ["users.list"]
    }
  },
  "decisions": {
    "delivery.lostAnswer": {
      "choice": "send-again",
      "by": "answered",
      "reason": "The receiver drops a message with an ID that it knows."
    }
  }
}
```

```ts
import {
  listAll,
  type DeliveryResult,
} from "@apet97/clockify-addon-sdk/define";
import type { JobHandler } from "../generated/handlers.js";

type Summary = { day: string; people: number; state: DeliveryResult["status"] };
const DAY_MS = 86_400_000;

const handler: JobHandler<"jobs.summary"> = async (ctx) => {
  const day = new Date(ctx.now()).toISOString().slice(0, 10);
  // The first run of a day stores its message. The key makes a second one impossible.
  if (!(await ctx.storage.get("summaries", day))) {
    const people = (await listAll(ctx.clockify.users.list)).length;
    const summary: Summary = { day, people, state: "waiting" };
    await ctx.storage.put("summaries", day, summary, { expectedRevision: 0 });
  }
  const address = await ctx.secrets.get("webhook-url");
  if (address === undefined) return { status: "not-configured" };
  // Every run goes through the messages that are not final, so one that had to wait still arrives.
  const { items } = await ctx.storage.list<Summary>("summaries", {
    after: new Date(ctx.now() - 30 * DAY_MS).toISOString().slice(0, 10),
  });
  for (const { value } of items) {
    if (value.state !== "waiting") continue;
    const { state: _, ...body } = value;
    const sent = await ctx.deliver({
      id: "summary-" + value.day,
      url: address,
      body,
    });
    await ctx.storage.put("summaries", value.day, {
      ...value,
      state: sent.status,
    });
  }
  return { status: "done" };
};
export default handler;
```

| Result                       | What it means                                                                                                                                                              | What to do                                                                                                                |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `delivered`                  | The receiver answered 2xx, whatever happened to the body after that.                                                                                                       | Final.                                                                                                                    |
| `refused`                    | The receiver refused this message, for example with 422. It does not have it.                                                                                              | Final. Show `reason`. A higher `attempt` starts over with a new body.                                                     |
| `waiting`, `until` is a time | A 429, or nobody listens at the address. With `send-again` also after a lost answer.                                                                                       | Keep the message. A later run calls `ctx.deliver` for it again.                                                           |
| `waiting`, `until` is `null` | The address or its credentials are wrong, for example 401, 404 or a redirect, or the limit of sends is reached. With `send-again` also a repeat that the receiver refused. | Keep the message and show `reason`. It goes out when `url` changes, or when a person asks for it and you raise `attempt`. |
| `unknown`                    | The answer was lost: a 5xx, a broken connection, no answer in 10 seconds, or the process stopped. The receiver may have the message.                                       | With `leave` final without `readBack`. Show it. With `readBack`, a later call asks again.                                 |

The fields of a message:

- `id`: The ID of the message: 1 to 200 visible ASCII characters, the same in every call for this message. Each send carries it in the `idempotency-key` header, so a receiver can drop a repeat.
- `url`: Where to send it. Read the setting again for each call, so that a corrected address counts.
- `body`: The body, sent as JSON. The first call stores its exact text, and each send posts that text, whatever a later call gives.
- `headers`: More request headers, such as `authorization`.
- `sign`: Sign each send: `header` carries `t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">`.
- `readBack`: An address of the receiver that tells whether it has the message: 200 when it has it, 404 when it never accepted it and will not accept it later. After a lost answer the add-on asks there before it decides anything. When `url` changed since the send, the add-on does not ask: another receiver cannot say what the first one has.
- `maxSends`: The most sends to one address. 10 when omitted.
- `attempt`: A person's decision to try a message again: a higher number than before. It starts over a message that the receiver does not have, with the body of this call. With `send-again` it also starts over a message that may have arrived, with the stored body. It never repeats a delivered message, nor a lost answer that the spec leaves.
- `localOrigin`: One loopback origin that may receive messages over http, for tests and local runs.

Keep a signing secret, a bot token or an address that holds a token in `ctx.secrets`, not in a table or in `ctx.storage`. The kit encrypts it with the key that protects the installation token. `npm run ready` types a value into each `secret` form field and fails when a table holds it in plain text. Check a typed address with `await addressProblem(address)` before you save it.

Test it with `testReceiver` from `@apet97/clockify-addon-sdk/testing`. Pass its `origin` as `localOrigin`, which allows one loopback origin over http. Never set it in production.

```ts
const receiver = await testReceiver();
t.after(() => receiver.close());
receiver.answer(
  { status: 429, retryAfter: 60 },
  504,
  "broken-body",
  "drop",
  "no-answer",
);
// Run the job, then read receiver.received: method, path, headers and body of each request.
```
