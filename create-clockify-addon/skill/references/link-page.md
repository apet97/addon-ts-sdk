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

- `url`: A URL that opens the link page for one subject. The credential is in the fragment. Use whole seconds from 60 to `MAX_LINK_EXPIRY_SECONDS` for `expiresIn` and 1 to 256 characters for `subject`, or it throws.

The handler types are `LinkHandler<"links.<id>">` and `LinkSubmitHandler<"links.<id>.submit">`. The submit handler also gets `body`. A `FormError` from `parseForm` becomes HTTP 400 with the field errors.

- `settings`: The managed setting values. A field without a saved value has its declared value.
- `workspaceId`: The workspace ID from the verified Clockify token.
- `addonId`: The add-on ID from the verified Clockify token.
- `clockify`: The Clockify operations in `uses`, for this workspace. A component calls with the viewer's token, other handlers with the installation token. Another operation throws `BridgeGuardError`.
- `storage`: JSON storage confined to this installation. Uninstall deletes it.
- `request`: The request: method, path, headers, query and body.
- `db`: The add-on's SQL database, or `undefined` with the memory store.
- `jobs`: Start this installation's declared jobs and read their subjects.
- `links`: Signed links to this installation's public link pages.
- `publicOrigin`: The add-on's public base URL, which the manifest gives as `baseUrl`.
- `subject`: The one subject that the link acts on.
- `expiresAt`: When the link stops working, in milliseconds since the epoch.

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
