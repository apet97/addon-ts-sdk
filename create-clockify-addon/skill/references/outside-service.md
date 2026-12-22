# Talk to a service outside Clockify

Declare each service in `outside`: whose address it is, what the add-on sends or reads, and the variables that the operator sets. See the [outside service fields](spec.md#outside-service). The proposal shows this to the person who approves the add-on.

```json
{
  "outside": {
    "mail": {
      "address": {
        "variable": "MAIL_API_URL"
      },
      "sends": ["the name and the hours of each person"],
      "variables": {
        "MAIL_API_KEY": {
          "type": "secret",
          "description": "The API key of the mail service."
        },
        "MAIL_FROM": {
          "type": "email",
          "description": "The sender of each mail."
        }
      }
    },
    "hook": {
      "address": {
        "typedBy": "ADMINS"
      },
      "sends": ["the hours of each project"]
    }
  },
  "components": {
    "panel": {
      "type": "sidebar",
      "actions": {
        "share": {
          "body": {
            "to": "string",
            "hook": "string"
          }
        }
      }
    }
  }
}
```

A handler calls a service only through `ctx.outside.<id>`. `npm run verify` rejects a call of `fetch` by itself or of a network module (`E_OUTSIDE_UNDECLARED`), an address in the code (`E_OUTSIDE_ADDRESS`), a body for a service without `sends` (`E_OUTSIDE_SENDS`), a declared service that no handler uses (`E_OUTSIDE_UNUSED`) and a variable read from the environment (`E_VARIABLE_UNDECLARED`). It does not look inside an npm package, so do not add a package that calls the service: call its HTTP API. `npm run ready` lists the packages that the handlers use.

```ts
import {
  HttpError,
  OutsideAddressError,
} from "@apet97/clockify-addon-sdk/define";
import type { ActionHandler } from "../generated/handlers.js";

const handler: ActionHandler<"components.panel.actions.share"> = async (
  ctx,
) => {
  const { mail, hook } = ctx.outside;
  const { MAIL_API_KEY, MAIL_FROM } = mail.variables;
  // Tell the person who types an address why the add-on does not call it.
  const problem = hook.problem(ctx.body.hook);
  if (problem) throw new HttpError(400, problem);
  try {
    // The path continues the declared address: MAIL_API_URL + "/messages".
    const sent = await mail.fetch("/messages", {
      method: "POST",
      headers: {
        authorization: `Bearer ${MAIL_API_KEY}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ from: MAIL_FROM, to: ctx.body.to, text: "Hours" }),
    });
    await sent.body?.cancel();
    if (!sent.ok)
      throw new HttpError(502, "The mail service refused the mail.");
    const posted = await hook.fetch(ctx.body.hook, {
      method: "POST",
      body: "{}",
    });
    await posted.body?.cancel();
    return {
      message: posted.ok ? "Sent." : "The address refused the message.",
    };
  } catch (error) {
    // Nothing was sent. After any other error the receiver may have the message.
    if (error instanceof OutsideAddressError)
      throw new HttpError(400, error.message);
    if (error instanceof HttpError) throw error;
    return { message: "A service did not answer. It may have the message." };
  }
};
export default handler;
```

For a service with `url` or `variable`:

- `variables`: The operator's values, checked at startup. Never log a secret one.
- `fetch`: Call the service. `path` continues its declared address, and `""` is the address itself. A query in the declared address stays in each call. A service without `sends` takes no body. The answer must be complete within 10 seconds, or 30 for a GET, and within 16 MiB. A redirect is not followed: its 3xx answer is the result.

For a service with `typedBy`:

- `variables`: The operator's values, checked at startup. Never log a secret one.
- `problem`: Why the add-on does not call this address, for the person who typed it, or `undefined` for a public https address.
- `fetch`: Call a typed address. Only a public host over https is called; another address throws `OutsideAddressError` and nothing is sent. A service without `sends` takes no body. The answer must be complete within 10 seconds, or 30 for a GET, and within 16 MiB. A redirect is not followed: its 3xx answer is the result.

Declare a variable that belongs to no service, such as a license key, in `variables` of the spec, and read it on `ctx.variables`.

The add-on refuses to start while a variable is missing or malformed, and the message names it. `.env.example` lists the variables with their meaning. Never log a secret one.

Tests and local runs send nothing to the internet. `OUTSIDE_LOCAL_ORIGIN` holds one loopback origin that gets every call to an outside service, with the path and query of the real address. The generated tests set it. `twin.outside.calls` lists what the add-on sent, and `twin.outside.answer = () => new Response(null, { status: 503 })` changes the answer. In `workflow/invariants.ts` the same receiver is `world.outside`. The local host and `npm run ready` start one too.
