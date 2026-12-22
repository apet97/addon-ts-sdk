# Talk to a service outside Clockify

Declare each service in `outside`: whose address it is, what the add-on sends or reads, and the variables that the operator sets. See the [outside service fields](spec.md#outside-service). The proposal shows this to the person who approves the add-on.

```json
{
  "outside": {
    "mail": {
      "address": {
        "variable": "MAIL_API_URL"
      },
      "sends": ["the number of people in the workspace"],
      "variables": {
        "MAIL_API_KEY": {
          "type": "secret",
          "description": "The API key of the mail service."
        },
        "MAIL_TO": {
          "type": "email",
          "description": "Who gets the summary."
        }
      }
    },
    "hook": {
      "address": {
        "typedBy": "ADMINS"
      },
      "sends": ["the number of people in the workspace"]
    }
  },
  "components": {
    "panel": {
      "type": "sidebar",
      "accessLevel": "ADMINS",
      "actions": {
        "connect": {}
      }
    }
  },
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

A handler calls only a declared service, in one of two ways. The kit gives both the same checks: https only, a typed address only on a public host, no redirect and a deadline.

| Call                                         | Use it for                                                                                                                                          |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ctx.deliver("<id>", message)` in a job      | A message that must arrive, such as a report, an alert or an export. The kit stores it before the first send, and sends it again when that is safe. |
| `ctx.outside.<id>.fetch(…)` in every handler | A read, and a call whose answer a person waits for. After an error the service may have the request, and nothing sends it again.                    |

`npm run verify` rejects a call of `fetch` by itself or of a network module, and a message to a service that the spec does not declare (`E_OUTSIDE_UNDECLARED`). It also rejects an address in the code (`E_OUTSIDE_ADDRESS`), a body or a message for a service without `sends` (`E_OUTSIDE_SENDS`), a declared service that no handler uses (`E_OUTSIDE_UNUSED`) and a variable read from the environment (`E_VARIABLE_UNDECLARED`). No comment accepts any of these. The check does not look inside an npm package, so do not add a package that calls the service: call its HTTP API. `npm run ready` lists the packages that the handlers use.

`npm run verify` also rejects a send with `ctx.outside` in a job, a webhook or a lifecycle hook, because nobody sees there that it failed (`E_RAW_SEND`). Use `ctx.deliver` from a job. When the handler needs the answer of the service, and a repeat does no harm, such as a search by POST, write `// raw-send: <reason>` above the call.

## Who gives each value

A value of the operator is a variable: it is the same for every installation, and the host keeps it. A secret of a person is in `ctx.secrets`: it belongs to one installation, and the kit keeps it.

| Who gives it                                                                                                                       | Where it is                                               | How a handler gets it                                                           |
| ---------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------- |
| The author, one address for everyone                                                                                               | `address.url` of the service                              | Give the path. The kit adds the address.                                        |
| The operator, for a service, such as its address or an API key                                                                     | `address.variable` and `variables` of the service         | The kit adds the address. The other values are in `ctx.outside.<id>.variables`. |
| The operator, for the add-on itself, such as a license key                                                                         | `variables` of the spec                                   | `ctx.variables.<NAME>`                                                          |
| A person in the add-on, or the add-on itself, and nobody else may see it: a signing secret, a token, an address that holds a token | `ctx.secrets`; a person types it in a `secret` form field | `await ctx.secrets.get(name)`                                                   |
| A person in the add-on, any other value                                                                                            | `settings`, `ctx.storage` or a table                      | As for each other setting.                                                      |

The add-on refuses to start while a variable is missing or malformed, and the message names it. `.env.example` lists the variables with their meaning. The kit encrypts each value in `ctx.secrets` with the key that protects the installation token, and uninstall deletes it. `npm run ready` types a value into each `secret` form field and fails when a table holds it in plain text. Never log a value of either kind.

## Send a message from a job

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

| Result                       | What it means                                                                                                                                                                     | What to do                                                                                                                                                                          |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `delivered`                  | The receiver answered 2xx, whatever happened to the body after that. With `readAnswer`, the body says that the service took the message.                                          | Final.                                                                                                                                                                              |
| `refused`                    | The receiver refused this message, for example with 422, or `readAnswer` said so. It does not have it.                                                                            | Final. Show `reason`. A higher `attempt` starts over with a new body.                                                                                                               |
| `waiting`, `until` is a time | A 429, nobody listens at the address, or `later` from `readAnswer`. With `send-again` also after a lost answer.                                                                   | Keep the message. A later run calls `ctx.deliver` for it again.                                                                                                                     |
| `waiting`, `until` is `null` | The address or its credentials are wrong, for example 401, 404 or a redirect, or the limit of sends is reached. With `send-again` also a repeat that the receiver refused.        | Keep the message and show `reason`. It goes out when its address changes, or when a person asks for it and you raise `attempt`.                                                     |
| `unknown`                    | The answer was lost: a 5xx, a broken connection, no answer in 10 seconds, or the process stopped. Or `readAnswer` could not read a 2xx answer. The receiver may have the message. | Show it. With `readBack`, a later call asks the service again. When the service cannot be asked, it is final with `leave`, and with `send-again` a higher `attempt` sends it again. |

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

## Let a person type an address

The page has a `secret` field, because an address such as a chat webhook holds a token:

```ts
import { form, secret } from "@apet97/clockify-addon-sdk/ui/blocks";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import type { ComponentHandler } from "../generated/handlers.js";
import { page } from "../generated/pages.js";

const handler: ComponentHandler<"components.panel"> = async (ctx) => {
  // The page says whether an address is saved, and never shows it.
  const set = (await ctx.secrets.get("hook")) !== undefined;
  return defineComponent({
    ...page("components.panel"),
    body: form({
      id: "connect",
      action: "/actions/connect",
      fields: [secret({ id: "hook", name: "Webhook address", set })],
      submit: "Test and save",
    }),
  })(ctx);
};
export default handler;
```

Now the page has a form of its own for `connect`, so the generator draws no button for that action. Run `npm run regenerate` after you wrote the form.

The action checks the address, tries it and saves it:

```ts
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
```

For a service with `url` or `variable`, `ctx.outside.<id>` has:

- `variables`: The operator's values, checked at startup. Never log a secret one.
- `fetch`: Call the service. `path` continues its declared address, and `""` is the address itself. A query in the declared address stays in each call. A service without `sends` takes no body. The answer must be complete within 10 seconds, or 30 for a GET, and within 16 MiB. A redirect is not followed: its 3xx answer is the result.

For a service with `typedBy`:

- `variables`: The operator's values, checked at startup. Never log a secret one.
- `problem`: Why the add-on does not call this address, for the person who typed it, or `undefined` for a public https address.
- `fetch`: Call a typed address. Only a public host over https is called; another address throws `OutsideAddressError` and nothing is sent. A service without `sends` takes no body. The answer must be complete within 10 seconds, or 30 for a GET, and within 16 MiB. A redirect is not followed: its 3xx answer is the result.

## Test it

Tests and local runs send nothing to the internet. `OUTSIDE_LOCAL_ORIGIN` holds one loopback origin that gets every call to an outside service, with the path and query of the real address. The generated tests set it, and `twin.outside` is the receiver there. In `workflow/invariants.ts` the same receiver is `world.outside`. The local host and `npm run ready` start one too. For a test that starts the add-on itself, `outsideReceiver` from `@apet97/clockify-addon-sdk/testing` gives one: pass its `variables` to the add-on.

```ts
// The next calls get these answers, in this order. The last one is how the Slack Web API answers a failure.
const failure = Response.json({ ok: false, error: "invalid_auth" });
twin.outside.answerNext(
  { status: 429, retryAfter: 60 },
  504,
  "broken-body",
  "drop",
  "no-answer",
  failure,
);
// Every other call gets this one. The default is HTTP 200 with {"ok":true}, a success of the Slack Web API.
twin.outside.answer = ({ path }) =>
  path === "/messages" ? 422 : Response.json({ ok: true });
// Run the job, then read twin.outside.calls: method, path, headers and body of each call.
```

`checkInvariants` makes the declared services fail, so you do not script that. In a run of a job, a service can refuse a message, answer 5xx or 429, or take the message and lose the answer. Before the settled rules, every service works again. So a message can wait until then, and a refused one never arrives: write a rule that compares what the service has with what the page says of each message. When a job has several messages for a service, `checkInvariants` also refuses the first one and fails if the job does not send the others. `npm run ready` shows the result as `jobs.messages`.
