# Add a link page

A link page is a public page for a person without a Clockify account. Only a signed link opens it. The link is for one subject of one installation and it expires.

Declare it in `links`. The generator adds `src/handlers/links.<id>.ts`, which renders the page content. With `submit`, it also adds `src/handlers/links.<id>.submit.ts`, which handles a same-origin POST from the page. The page loads the generated script and style, so the forms, tables and lists of `@apet97/clockify-addon-sdk/ui/blocks` work on it. See the [link page fields](spec-parts.md#link-page).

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

A handler makes a link with `ctx.links.url(id, { subject, expiresIn })`. A link without `expiresIn` is valid for 7 days. No link is valid for more than 92 days. A link stops working when the installation is removed, or at once when a handler calls `ctx.links.revoke(id, { subject })`: every link of the subject then ends, and the page says so. A link that the add-on makes after that works. The SDK does not count how often a link is used. To make a link work once, keep the state of its subject in the database.

- `url`: A URL that opens the link page for one subject. The credential is in the fragment. Use whole seconds from 60 to `MAX_LINK_EXPIRY_SECONDS` for `expiresIn` and 1 to 256 characters for `subject`, or it throws. For a `feed` link the credential is in the `key` query parameter, the URL has no expiry, and it replaces the subject's previous feed URL, which stops working. Omit `expiresIn` for a feed link.
- `revoke`: Stop every link that exists for the subject. A link that `url` makes later works. For a feed link, returns whether one was active. The add-on does not keep its page links, so for these it always returns true.

With `"feed": true` the link is an endpoint for Excel, Power BI or another tool instead of a page. `ctx.links.url` returns a URL with the credential in the `key` query parameter; a client can send it as `Authorization: Bearer <key>` instead. A GET returns the handler's response as it is, so return `json(value)` or `httpResponse({ headers: { "content-type": "text/csv" }, body })`. A feed URL has no expiry. A new `url` for the same subject replaces it and `ctx.links.revoke` stops it. With `submit` it also takes a POST from another system: `incoming-call.md`. Let a failed Clockify call throw: the kit answers 503 with `Retry-After` when a later pull can succeed, and a status without it when not. See `examples/data-feeds`.

The handler types are `LinkHandler<"links.<id>">` and `LinkSubmitHandler<"links.<id>.submit">`. The submit handler also gets `body`. A `FormError` from `parseForm` becomes HTTP 400 with the field errors. `ctx` has `settings`, `workspaceId`, `addonId`, `clockify`, `storage`, `request`, `db`, `now`, `jobs`, `links`, `publicOrigin`, `subject`, `expiresAt`. `context.md` says what each of them is.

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

In a test, `open` of `startTwin` opens the link as the client does, and sends the form of the page. In an invariant suite, `world.open` does it and returns a `Response`: read `await page.text()`.

```ts
const page = await twin.open(link);
assert.equal(page.status, 200);
assert.match(page.body, /client-42/);
// The values of the form, as the submit handler gets them in ctx.body.
assert.equal((await twin.open(link, { decision: "yes" })).status, 200);
```

## A page for a client who comes back

| The request | Take | Why |
| --- | --- | --- |
| A client decides or looks once | A page link | It ends by itself, so a forwarded link does not stay open. |
| A client opens their page again and again | A page link that an admin renews | The credential stays in the fragment, which no server log holds. Each link still ends. |
| A tool such as Excel reads data on a schedule | A `feed` link | It has no end, and a tool cannot ask for a new link. |

Do not take a feed link for a person only because it never ends or because an admin must be able to withdraw it: `ctx.links.revoke` stops a page link too. Its credential is in the query, so it lands in browser history and in logs, and it works until `ctx.links.revoke`. It has no page script, so no form works on it.

A page link ends after 92 days at the latest, and an open page cannot make it longer. The add-on renews it by making a new link for the same subject, before or after the old one ends. The old link works until its own end, or until `ctx.links.revoke`. Name the subject after the client, not after the link, so that the new link opens the same data. This action makes the link and stores its end:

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
