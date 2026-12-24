# Talk to a service outside Clockify

Declare each service in `outside`: whose address it is, what the add-on sends or reads, and the variables that the operator sets ([fields](spec-parts.md#outside-service)). The proposal shows this to the person who approves the add-on.

{{json outside}}

A handler calls only a declared service, in one of two ways. Both use https only, call a typed address only on a public host, follow no redirect and have a deadline. One exception: an address in `address.variable` can be plain http on the same computer, such as `http://127.0.0.1:4400/api` for a test service. The code stays the same.

| Call                                         | Use it for                                                                                                                                          |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ctx.deliver("<id>", message)` in a job      | A message that must arrive, such as a report, an alert or an export. The kit stores it before the first send, and sends it again when that is safe. |
| `ctx.outside.<id>.fetch(…)` in every handler | A read, and a call whose answer a person waits for. After an error the service may have the request, and nothing sends it again.                    |

For a message that must arrive, read `send-message.md`. When a person types the address, such as a chat webhook, read `typed-address.md`.

`npm run verify` rejects:

- `fetch` by itself, a network module, another program such as `curl`, and a message to an undeclared service (`E_OUTSIDE_UNDECLARED`)
- an address in the code (`E_OUTSIDE_ADDRESS`)
- a body or a message for a service without `sends` (`E_OUTSIDE_SENDS`)
- a call of a service with `reads` but without an example answer (`E_OUTSIDE_ANSWERS`)
- a declared service that no handler uses (`E_OUTSIDE_UNUSED`)
- a variable read from the environment (`E_VARIABLE_UNDECLARED`)
- a send with `ctx.outside` in a job, webhook or lifecycle hook, because nobody sees that it failed (`E_RAW_SEND`): use `ctx.deliver` from a job

Two of them accept a comment above the call. When the handler needs the answer and a repeat does no harm, such as a search by POST, write `// raw-send: <reason>`. When a program sends nothing, write `// raw-program: <reason>`. The check does not look inside an npm package, so do not add a package that calls the service: call its HTTP API. `npm run ready` lists the packages that the handlers use.

## Take back what was sent

Some calls must be undone when their reason goes away, such as a reservation for work that is cancelled. When the answer is lost, the service may have the reservation. An add-on that stores it only after a good answer then never cancels it. So store it before the call, and go through the stored ones in each run:

```ts
// Before the call: from now on the service may have it.
await ctx.storage.put("reservations", id, "sent");
const answer = await reserve(id); // undefined when the answer is lost
if (answer?.ok) await ctx.storage.put("reservations", id, "confirmed");

// In each run, for each stored one whose reason is gone, also when it is only "sent":
const cancelled = await cancel(id);
// Any other answer, and none, keeps the record, so the next run tries again.
if (cancelled?.ok || cancelled?.status === 404)
  await ctx.storage.delete("reservations", id);
```

Send one that is only `"sent"` again in the next run when its reason is still there and the service drops a repeat. `ctx.deliver` does not cancel: it brings one message, and after a lost answer it waits at least 5 minutes before it sends again.

## Who gives each value

A value of the operator is a variable: the same for every installation, kept by the host. A secret of a person is in `ctx.secrets`: one for each installation, kept by the kit.

| Who gives it                                                                                                                       | Where it is                                               | How a handler gets it                                                           |
| ---------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------- |
| The author, one address for everyone                                                                                               | `address.url` of the service                              | Give the path. The kit adds the address.                                        |
| The operator, for a service, such as its address or an API key                                                                     | `address.variable` and `variables` of the service         | The kit adds the address. The other values are in `ctx.outside.<id>.variables`. |
| The operator, for the add-on itself, such as a license key                                                                         | `variables` of the spec                                   | `ctx.variables.<NAME>`                                                          |
| A person in the add-on, or the add-on itself, and nobody else may see it: a signing secret, a token, an address that holds a token | `ctx.secrets`; a person types it in a `secret` form field | `await ctx.secrets.get(name)`                                                   |
| A person in the add-on, any other value                                                                                            | `settings`, `ctx.storage` or a table                      | As for each other setting.                                                      |

While a variable is missing or malformed, the add-on refuses to start and names it. To start it before the operator has the values, such as to read `/manifest`, put an example value in `.env` (`.dev.vars` for a Worker). A value in the environment of the host replaces it. `.env.example` lists the variables with their meaning. The kit encrypts each value in `ctx.secrets` with the key that protects the installation token, and uninstall deletes it. `npm run ready` types a value into each `secret` form field and fails when a table holds it in plain text. Never log a value of either kind.

## Test it

Tests and local runs send nothing to the internet: every call to an outside service goes to the loopback origin in `OUTSIDE_LOCAL_ORIGIN`, with the path and query of the real address. The generated tests set it, and `twin.outside` receives there (`world.outside` in `workflow/invariants.ts`). The local host and `npm run ready` start a receiver too. For a test that starts the add-on itself, use `outsideReceiver` from `@apet97/clockify-addon-sdk/testing` and pass its `variables` to the add-on.

For a service that the add-on reads, give an example of each answer in the spec, by a part of the path: `"answers": { "/rates": { "EUR": 0.92 }, "/team.ics": "BEGIN:VCALENDAR…" }`. The receiver answers with it. Without one it answers `{"ok":true}`, and every check sees only what the handler does with an answer that it cannot read.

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
// Every other call gets this one. The default is the example in `answers`, or {"ok":true}, a success of the Slack Web API.
twin.outside.answer = ({ path }) =>
  path === "/messages" ? 422 : Response.json({ ok: true });
// Run the job, then read twin.outside.calls: method, path, headers and body of each call.
```

`checkInvariants` makes the declared services fail, so you do not script that. In a job run, a service can refuse a message, answer 5xx or 429, or take the message and lose the answer. Such a fault can answer in place of `world.outside.answer`, which then does not get the message. So a rule that counts what was sent reads `world.outside.calls`. Every service works again before the settled rules. So a message can wait until then, and a refused one never arrives: write a rule that compares what the service has with what the page says of each message. For a job with several messages, `checkInvariants` also refuses the first one and fails when the job does not send the others. `npm run ready` shows the result as `jobs.messages`.
