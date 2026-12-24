# Add a link page

A link page is a public page for a person without a Clockify account. Only a signed link opens it. The link is for one subject of one installation and it expires.

Declare it in `links`. The generator adds `src/handlers/links.<id>.ts`, which renders the page content. With `submit`, it also adds `src/handlers/links.<id>.submit.ts`, which handles a same-origin POST from the page. The page loads the generated script and style, so the forms, tables and lists of `@apet97/clockify-addon-sdk/ui/blocks` work on it. See the [link page fields](spec-parts.md#link-page).

{{json link}}

A handler makes a link with `ctx.links.url(id, { subject, expiresIn })`. A link without `expiresIn` is valid for {{linkDays}} days. No link is valid for more than {{longestLinkDays}} days. A link stops working when the installation is removed, or at once when a handler calls `ctx.links.revoke(id, { subject })`: every link of the subject then ends, and the page says so. A link that the add-on makes after that works. The SDK does not count how often a link is used. To make a link work once, keep the state of its subject in the database.

{{fields AddonLinks}}

With `"feed": true` the link is an endpoint for Excel, Power BI or another tool instead of a page. `ctx.links.url` returns a URL with the credential in the `key` query parameter; a client can send it as `Authorization: Bearer <key>` instead. A GET returns the handler's response as it is, so return `json(value)` or `httpResponse({ headers: { "content-type": "text/csv" }, body })`. A feed URL has no expiry. A new `url` for the same subject replaces it and `ctx.links.revoke` stops it. With `submit` it also takes a POST from another system: `incoming-call.md`. Let a failed Clockify call throw: the kit answers 503 with `Retry-After` when a later pull can succeed, and a status without it when not. See `examples/data-feeds`.

The handler types are `LinkHandler<"links.<id>">` and `LinkSubmitHandler<"links.<id>.submit">`. The submit handler also gets `body`. A `FormError` from `parseForm` becomes HTTP 400 with the field errors. {{has LinkContext}}

{{handler link links.decide}}

{{handler link links.decide.submit}}

In a test, `open` of `startTwin` opens the link as the client does, and sends the form of the page. In an invariant suite, `world.open` does it and returns a `Response`: read `await page.text()`.

```ts
const page = await twin.open(link);
assert.equal(page.status, 200);
assert.match(page.body, /client-42/);
// The values of the form, as the submit handler gets them in ctx.body.
assert.equal((await twin.open(link, { decision: "yes" })).status, 200);
```

## A page for a client who comes back

| The request                                   | Take                             | Why                                                                                    |
| --------------------------------------------- | -------------------------------- | -------------------------------------------------------------------------------------- |
| A client decides or looks once                | A page link                      | It ends by itself, so a forwarded link does not stay open.                             |
| A client opens their page again and again     | A page link that an admin renews | The credential stays in the fragment, which no server log holds. Each link still ends. |
| A tool such as Excel reads data on a schedule | A `feed` link                    | It has no end, and a tool cannot ask for a new link.                                   |

Do not take a feed link for a person only because it never ends or because an admin must be able to withdraw it: `ctx.links.revoke` stops a page link too. Its credential is in the query, so it lands in browser history and in logs, and it works until `ctx.links.revoke`. It has no page script, so no form works on it.

A page link ends after {{longestLinkDays}} days at the latest, and an open page cannot make it longer. The add-on renews it by making a new link for the same subject, before or after the old one ends. The old link works until its own end, or until `ctx.links.revoke`. Name the subject after the client, not after the link, so that the new link opens the same data. This action makes the link and stores its end:

{{handler link components.clients.actions.renew}}

The admin page has the form for the action and lists the stored ends, so that a person sees which link to send next:

{{handler link components.clients}}

An add-on that can send messages does it alone: a job with `every: "day"` makes and sends the next link a few days before `endsAt`.
