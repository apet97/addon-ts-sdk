# Let a person type the address of a service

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
