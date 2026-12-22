# Add a link page

A link page is a public page for a person without a Clockify account. Only a signed link opens it. The link is for one subject of one installation and it expires.

Declare it in `links`. The generator adds `src/handlers/links.<id>.ts`, which renders the page content. With `submit`, it also adds `src/handlers/links.<id>.submit.ts`, which handles a same-origin POST from the page. The page loads the generated script and style, so the forms, tables and lists of `@apet97/clockify-addon-sdk/ui/blocks` work on it. See the [link page fields](spec.md#link-page).

```json
{
  "links": {
    "decide": {
      "title": "Decision",
      "submit": true
    }
  },
  "components": {
    "clients": {
      "type": "sidebar",
      "accessLevel": "ADMINS",
      "actions": {
        "renew": {
          "body": {
            "client": "string"
          }
        }
      }
    }
  }
}
```

A handler makes a link with `ctx.links.url(id, { subject, expiresIn })`. A link without `expiresIn` is valid for 7 days. No link is valid for more than 30 days. A link stops working when the installation is removed. The SDK does not count how often a link is used. To make a link work once, keep the state of its subject in the database.

- `url`: A URL that opens the link page for one subject. The credential is in the fragment. Use whole seconds from 60 to `MAX_LINK_EXPIRY_SECONDS` for `expiresIn` and 1 to 256 characters for `subject`, or it throws. For a `feed` link the credential is in the `key` query parameter, the URL has no expiry, and it replaces the subject's previous feed URL, which stops working. Omit `expiresIn` for a feed link.
- `revoke`: Revoke the current URL of a feed link's subject. Returns whether one was active. Page links expire instead.

With `"feed": true` the link is a pull endpoint for Excel, Power BI or another tool instead of a page. `ctx.links.url` returns a URL with the credential in the `key` query parameter; a client can send it as `Authorization: Bearer <key>` instead. A GET returns the handler's response as it is, so return `json(value)` or `httpResponse({ headers: { "content-type": "text/csv" }, body })`. A feed URL has no expiry. A new `url` for the same subject replaces it and `ctx.links.revoke` stops it. A feed answers GET only, so it takes no `submit`. Let a failed Clockify call throw: the kit answers 503 with `Retry-After` when a later pull can succeed, and a status without it when not. See `examples/data-feeds`.

The handler types are `LinkHandler<"links.<id>">` and `LinkSubmitHandler<"links.<id>.submit">`. The submit handler also gets `body`. A `FormError` from `parseForm` becomes HTTP 400 with the field errors.

- `settings`: The managed setting values. A field without a saved value has its declared value.
- `workspaceId`: The workspace ID from the verified Clockify token.
- `addonId`: The add-on ID from the verified Clockify token.
- `clockify`: The Clockify operations in `uses`, for this workspace. A component, a view and an action call with the viewer's token, and so with the viewer's rights. A webhook, a lifecycle hook, a job and a link page call with the installation token. `installed` and `deleted` have no client. Another operation throws `BridgeGuardError`.
- `storage`: JSON storage confined to this installation. Uninstall deletes it.
- `request`: The request: method, path, headers, query and body.
- `db`: The add-on's SQL database, or `undefined` with the memory store.
- `now`: The time in milliseconds since the epoch, on the add-on's clock (the `now` given to `instantiate`): the real time in production, Clockify's time under `checkInvariants` and the local host. Read the time here, not from `Date.now()` or `new Date()`, so that tests run the handler at the dates they choose. A reading of Clockify is as old as its request: to compare which state is newer, take the time before the read.
- `jobs`: Start this installation's declared jobs and read their subjects.
- `links`: Signed links to this installation's public link pages.
- `publicOrigin`: The add-on's public base URL, which the manifest gives as `baseUrl`.
- `subject`: The one subject that the link acts on.
- `expiresAt`: When the link stops working, in milliseconds since the epoch. `Infinity` for a feed link, which works until revoked.

```ts
import type { LinkHandler } from "../generated/handlers.js";
import { html } from "@apet97/clockify-addon-sdk/ui/blocks";
const handler: LinkHandler<"links.decide"> = (ctx) =>
  html`<p>${ctx.subject}</p>`;
export default handler;
```

```ts
import type { LinkSubmitHandler } from "../generated/handlers.js";

const handler: LinkSubmitHandler<"links.decide.submit"> = () => ({ ok: true });
export default handler;
```

## A page for a client who comes back

| The request                                   | Take                             | Why                                                                                    |
| --------------------------------------------- | -------------------------------- | -------------------------------------------------------------------------------------- |
| A client decides or looks once                | A page link                      | It ends by itself, so a forwarded link does not stay open.                             |
| A client opens their page again and again     | A page link that an admin renews | The credential stays in the fragment, which no server log holds. Each link still ends. |
| A tool such as Excel reads data on a schedule | A `feed` link                    | It has no end, and a tool cannot ask for a new link.                                   |

Do not take a feed link for a person only because it never ends. Its credential is in the query, so it lands in browser history and in logs, and it works until `ctx.links.revoke`. It has no page script and no `submit`.

A page link ends after 30 days at the latest, and an open page cannot make it longer. The add-on renews it by making a new link for the same subject, before or after the old one ends. The old link works until its own end. Name the subject after the client, not after the link, so that the new link opens the same data. This action makes the link and stores its end:

```ts
import { MAX_LINK_EXPIRY_SECONDS } from "@apet97/clockify-addon-sdk/define";
import type { ActionHandler } from "../generated/handlers.js";

const handler: ActionHandler<"components.clients.actions.renew"> = async (
  ctx,
) => {
  // The same subject opens the same page, so the client keeps their page under the new link.
  const subject = ctx.body.client;
  const url = await ctx.links.url("decide", {
    subject,
    expiresIn: MAX_LINK_EXPIRY_SECONDS,
  });
  const endsAt = ctx.now() + MAX_LINK_EXPIRY_SECONDS * 1000;
  // Keep the end, not the link: the link is a credential. The page can then show which links end soon.
  await ctx.storage.put("links", subject, { endsAt });
  return {
    message: `Send this link to the client. It works until ${new Date(endsAt).toISOString().slice(0, 10)}: ${url}`,
  };
};
export default handler;
```

The admin page has the form for the action and lists the stored ends, so that a person sees which link to send next:

```ts
import { text } from "@apet97/clockify-addon-sdk/define";
import { form, table } from "@apet97/clockify-addon-sdk/ui/blocks";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import type { ComponentHandler } from "../generated/handlers.js";
import { page } from "../generated/pages.js";

const client = text({
  id: "client",
  name: "Client",
  value: "",
  required: true,
});

const handler: ComponentHandler<"components.clients"> = async (ctx) => {
  const links = [];
  let after: string | undefined;
  do {
    const found = await ctx.storage.list<{ endsAt: number }>("links", {
      after,
    });
    links.push(...found.items);
    after = found.next;
  } while (after);
  return defineComponent({
    ...page("components.clients"),
    body: [
      form({
        id: "renew",
        action: "/actions/renew",
        fields: [client],
        submit: "Make a link",
        values: {},
      }),
      table({
        caption: "Links",
        rows: links,
        key: ({ key }) => key,
        empty: "No link yet.",
        columns: [
          { label: "Client", value: ({ key }) => key, rowHeader: true },
          {
            label: "Works until",
            value: ({ value }) =>
              new Date(value.endsAt).toISOString().slice(0, 10),
          },
        ],
      }),
    ],
  })(ctx);
};
export default handler;
```

An add-on that can send messages does it alone: a job with `every: "day"` makes and sends the next link a few days before `endsAt`.
