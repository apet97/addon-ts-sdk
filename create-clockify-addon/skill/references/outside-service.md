# Talk to a service outside Clockify

Declare each service in `outside`: whose address it is, what the add-on sends or reads, and the variables that the operator sets. See the [outside service fields](spec-parts.md#outside-service). The proposal shows this to the person who approves the add-on.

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

| Call | Use it for |
| --- | --- |
| `ctx.deliver("<id>", message)` in a job | A message that must arrive, such as a report, an alert or an export. The kit stores it before the first send, and sends it again when that is safe. |
| `ctx.outside.<id>.fetch(…)` in every handler | A read, and a call whose answer a person waits for. After an error the service may have the request, and nothing sends it again. |

For a message that must arrive, read `send-message.md`. When a person types the address of the service, such as a chat webhook, read `typed-address.md`.

`npm run verify` rejects a call of `fetch` by itself or of a network module, and a message to a service that the spec does not declare (`E_OUTSIDE_UNDECLARED`). It also rejects an address in the code (`E_OUTSIDE_ADDRESS`), a body or a message for a service without `sends` (`E_OUTSIDE_SENDS`), a declared service that no handler uses (`E_OUTSIDE_UNUSED`) and a variable read from the environment (`E_VARIABLE_UNDECLARED`). No comment accepts any of these. The check does not look inside an npm package, so do not add a package that calls the service: call its HTTP API. `npm run ready` lists the packages that the handlers use.

`npm run verify` also rejects a send with `ctx.outside` in a job, a webhook or a lifecycle hook, because nobody sees there that it failed (`E_RAW_SEND`). Use `ctx.deliver` from a job. When the handler needs the answer of the service, and a repeat does no harm, such as a search by POST, write `// raw-send: <reason>` above the call.

## Who gives each value

A value of the operator is a variable: it is the same for every installation, and the host keeps it. A secret of a person is in `ctx.secrets`: it belongs to one installation, and the kit keeps it.

| Who gives it | Where it is | How a handler gets it |
| --- | --- | --- |
| The author, one address for everyone | `address.url` of the service | Give the path. The kit adds the address. |
| The operator, for a service, such as its address or an API key | `address.variable` and `variables` of the service | The kit adds the address. The other values are in `ctx.outside.<id>.variables`. |
| The operator, for the add-on itself, such as a license key | `variables` of the spec | `ctx.variables.<NAME>` |
| A person in the add-on, or the add-on itself, and nobody else may see it: a signing secret, a token, an address that holds a token | `ctx.secrets`; a person types it in a `secret` form field | `await ctx.secrets.get(name)` |
| A person in the add-on, any other value | `settings`, `ctx.storage` or a table | As for each other setting. |

The add-on refuses to start while a variable is missing or malformed, and the message names it. `.env.example` lists the variables with their meaning. The kit encrypts each value in `ctx.secrets` with the key that protects the installation token, and uninstall deletes it. `npm run ready` types a value into each `secret` form field and fails when a table holds it in plain text. Never log a value of either kind.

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
