# Add a link page

A link page is a public page for a person without a Clockify account. Only a signed link opens it. The link is for one subject of one installation and it expires.

The spec has no `links` field yet, so a generated project cannot declare a link page. An add-on written with `defineAddon` from `@apet97/clockify-addon-sdk/define` declares link pages in `links`, with `linkPage()`.

A handler makes a link with `ctx.links.url(id, { subject, expiresIn })`. A link without `expiresIn` is valid for 7 days. No link is valid for more than 30 days.

- `url`: A URL that opens the link page for one subject. The credential is in the fragment.

`linkPage()` takes `uses`, `path`, `title`, `scriptPath`, `stylePath`.

- `handler`: Render the page content. Runs only for a valid, unexpired link to an active installation.
- `parseBody`: Validate a submission. Throw to reject it with HTTP 400.
- `submit`: Handle a same-origin POST from the link page.

The page handler gets `ctx` with `settings`, `workspaceId`, `addonId`, `clockify`, `request`, `db`, `jobs`, `publicOrigin`.

- `links`: Signed links to this installation's public link pages.
- `subject`: The one subject that the link acts on.
- `expiresAt`: When the link stops working, in milliseconds since the epoch.
