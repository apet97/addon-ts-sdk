# Add a link page

A link page is a public page for a person without a Clockify account. Only a signed link opens it. The link is for one subject of one installation and it expires.

Declare it in `links`. The generator adds `src/handlers/links.<id>.ts`, which renders the page content. With `submit`, it also adds `src/handlers/links.<id>.submit.ts`, which handles a same-origin POST from the page. The page loads the generated script and style, so the forms, tables and lists of `@apet97/clockify-addon-sdk/ui/blocks` work on it. See the [link page fields](spec.md#link-page).

```json
{
  "links": {
    "decide": {
      "title": "Decision",
      "uses": ["workspaces.get"],
      "submit": true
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
- `clockify`: The Clockify operations in `uses`, for this workspace. A component calls with the viewer's token, other handlers with the installation token. Another operation throws `BridgeGuardError`.
- `storage`: JSON storage confined to this installation. Uninstall deletes it.
- `request`: The request: method, path, headers, query and body.
- `db`: The add-on's SQL database, or `undefined` with the memory store.
- `now`: The time in milliseconds since the epoch, on the add-on's clock (the `now` given to `instantiate`): the real time in production, Clockify's time under `checkInvariants` and the local host. Read the time here, not from `Date.now()` or `new Date()`, so that tests run the handler at the dates they choose.
- `jobs`: Start this installation's declared jobs and read their subjects.
- `links`: Signed links to this installation's public link pages.
- `publicOrigin`: The add-on's public base URL, which the manifest gives as `baseUrl`.
- `subject`: The one subject that the link acts on.
- `expiresAt`: When the link stops working, in milliseconds since the epoch. `Infinity` for a feed link, which works until revoked.

```ts
import type { LinkHandler } from "../generated/handlers.js";
import { html } from "@apet97/clockify-addon-sdk/ui/blocks";
// ctx.clockify is bound to this workspace, so leave out workspaceId. Parameters, `?` when optional:
//   ctx.clockify.workspaces.get()
//     Helper: const currency = await workspaceCurrency(ctx.clockify);
//     workspaceCurrency comes from "@apet97/clockify-addon-sdk/define". It gives the default currency code, such as "USD". Clockify amounts are in its minor units.
const handler: LinkHandler<"links.decide"> = (ctx) =>
  html`<p>${ctx.subject}</p>`;
export default handler;
```

```ts
import type { LinkSubmitHandler } from "../generated/handlers.js";

// ctx.clockify is bound to this workspace, so leave out workspaceId. Parameters, `?` when optional:
//   ctx.clockify.workspaces.get()
//     Helper: const currency = await workspaceCurrency(ctx.clockify);
//     workspaceCurrency comes from "@apet97/clockify-addon-sdk/define". It gives the default currency code, such as "USD". Clockify amounts are in its minor units.
const handler: LinkSubmitHandler<"links.decide.submit"> = () => ({ ok: true });
export default handler;
```
