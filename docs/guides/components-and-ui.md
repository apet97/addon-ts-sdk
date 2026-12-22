# Components and UI

## Mental model

A component crosses two security boundaries. The server must verify the Clockify-signed user context
before returning content, and the browser must restrict framing and messaging to the exact Clockify
parent. Passing one boundary does not weaken the other.

The component `auth_token` is transient request input. It is not the installation credential used
for webhooks or outbound API calls.

## What Clockify sends

Clockify loads the registered component path in an iframe and adds `auth_token` to the query URL.
After verification, handlers can receive claims such as `workspaceId`, `addonId`, `user`,
`workspaceRole`, `language`, `theme`, `backendUrl`, and other environment URLs when Clockify includes
them.

Clockify also sends browser messages from the embedding parent window. Those messages are separate
from the HTTP component request and must pass both origin and source checks.

## What the SDK does

`withClockifyVerifiedComponentRequest()` reads the single `auth_token` query value, verifies its
RS256 signature, issuer, subject, type, and required expiration, and passes the verified claims to
the handler. Missing, duplicate, expired, invalid, or context-mismatched tokens produce
`401 Unauthorized` before the handler runs.

`createClockifyHtmlResponse()` adds a no-store HTML content type, a restrictive CSP, referrer and
MIME protections, and the configured `frame-ancestors`. `createClockifyBridge()` accepts only an
exact HTTPS parent origin outside canonical loopback development, checks both `event.origin` and
`event.source`, and targets that same origin for outbound messages.

`applyClockifyTheme()` and `applyClockifyLanguage()` normalize verified theme and language values for
a document root. `formatClockifyDate()` uses the requested date or time fields, `dateStyle`, or
`timeStyle` when you supply them. It uses the medium date style only when you supply none of these
options. The `/ui` entrypoint also exports the runtime-neutral `isClockifyAdminRole()` helper, so
browser code does not have to import the broader Clockify entrypoint. These helpers do not verify a
token themselves.

To render component text, interpolate `escapeClockifyHtmlText(label)` into the HTML and return
`createClockifyComponentHtmlResponse(html, { parentOrigin })`. CSP exact-origin validation
rejects wildcard hosts, including `https://*.example.com`.

From `@apet97/clockify-addon-sdk/ui`, use `CLOCKIFY_WINDOW_EVENTS` for the documented event
titles. `bridge.subscribe(CLOCKIFY_WINDOW_EVENTS.URL_CHANGED, handler)` delivers a string and
drops non-string bodies. Other event bodies are typed as `unknown`. The subscription returns
an unsubscribe function. Use `createClockifyDateFormatter(locale, options)` to reuse the same
`Intl.DateTimeFormat` when rendering multiple dates.

## What your application must do

Set `CLOCKIFY_PARENT_ORIGIN` to the exact origin that actually embeds the component, such as the
developer-workspace origin during development and the production app origin in production. Never
use `*`, add a path, or widen the CSP to make an iframe error disappear.

Use only verified claims for authorization or personalization. If the browser needs theme,
language, or non-secret identity context, pass a minimal escaped or serialized projection; do not
re-emit the token. The query `auth_token` must not enter logs, persistence, HTML, links, redirects,
analytics, or browser storage.

Installation tokens, webhook tokens, and outbound credentials remain server-side. A component
request does not replace the installation-storage flow.

## Smallest correct path

The generated component handler fails closed when parent-origin wiring is absent:

```typescript
import {
  createClockifyHtmlResponse,
  withClockifyVerifiedComponentRequest,
} from "@apet97/clockify-addon-sdk";

addon.registerComponent(
  component,
  withClockifyVerifiedComponentRequest(parser, async () => {
    const parentOrigin = environment.CLOCKIFY_PARENT_ORIGIN;
    if (!parentOrigin) {
      return { status: 503, body: "CLOCKIFY_PARENT_ORIGIN is not configured." };
    }
    return createClockifyHtmlResponse(
      "<!doctype html><html><body><main>Clockify add-on ready.</main></body></html>",
      { frameAncestors: [parentOrigin] },
    );
  }),
);
```

Create the browser bridge with that same exact parent origin, subscribe only to messages your UI
understands, and call `dispose()` when the component is torn down. Apply theme and language from the
verified, non-secret context supplied by your server.

## Pages with UI blocks

`@apet97/clockify-addon-sdk/ui/blocks` renders the common parts of a page on the server, inside the
Clockify iframe and on [signed link pages](../how-an-addon-works.md#routes-and-credentials):

- `` html`...` `` escapes every value. `unsafeHtml(markup)` is the only way to use markup as it is.
- `table()` has a caption and `scope` on each header cell. `table()` and `list()` sort by `order`,
  then by `key`, show `empty` when there are no rows, and show `pageSize` rows on each page. When
  they do not hold all rows, they say how many there are.
- `form()` binds each label to its field and links hints and errors with `aria-describedby`. An
  error starts with "Error:", so color is not the only signal. Results go to an `aria-live` output.
- `parseForm()` checks a submission against the same fields and throws `FormError`. The action or
  link route then answers `400 { errors }`, and the page shows each message next to its field.
- `secret()` is a field for a saved secret. The page shows whether a secret is set and never shows
  its value. An empty submission keeps the secret, and a separate box clears it.

- `date()`, `file()`, `hidden()` and `labels` of a dropdown cover a day, the text of a file, the ID of
  a record and a choice whose text differs from its value.

The page handler is the one place that draws the page. After an action succeeds, the script asks the
handler for the page again, with the token in the `x-addon-token` header, and shows the new content.
A form without `action` puts its fields in the page's query, which `parseQuery()` reads, and draws the
page the same way. Several such forms on one page keep each other's fields. `rowPart()` does this for one page of a long list. A refused action changes
nothing on the page, so what a person typed stays.

A component or settings path accepts the header only from the add-on's own origin: a request without
`Sec-Fetch-Site: same-origin` answers `403`, as for a view.

Serve `pageScript()` as a module asset and `pageStyle` as a style asset. The script submits forms
with the page credential through the action or link route, so the same-origin and credential checks
apply. Projects from `create-clockify-addon` serve them as `/assets/actions.js` and
`/assets/page.css`. See the [API reference](../../addon-sdk/docs/api-reference.md#ui-blocks).

## Failure behavior

- `401 Unauthorized` means component verification failed; the handler did not run. Check the
  missing/duplicate `auth_token`, expiration, manifest key, and any expected workspace/add-on
  context.
- A view or action (`defineAddon` `views` and `actions`) answers `401` to a request that carries no
  credential at all, and `403` to one that carries a token but comes from another origin or lacks the
  page's same-origin metadata (`Origin` on a POST, `Sec-Fetch-Site: same-origin` on a GET). Call
  one in a test with `emulateAddon(...).sendFromComponent(path, { method, body })`, which sends what
  the page sends; a generated Node project wraps it as `twin.call` in `tests/twin.ts`.
- A view, action or page handler that lets a Clockify call fail because the record does not exist
  answers `404 { "error": … }`. Clockify answers an unknown or malformed ID with HTTP 400 code 501
  (`Project doesn't belong to Workspace`) more often than 404; both count, and so does a
  malformed ID that the SDK does not send, through `await isClockifyNotFound(error)` from
  `@apet97/clockify-addon-sdk/clockify115`. Any other error still answers `500`.
- `503 Service Unavailable` in the generated route means verification succeeded but
  `CLOCKIFY_PARENT_ORIGIN` was not configured. It is a setup failure, not an authentication result.
- A syntactically invalid, path-bearing, wildcard, or insecure non-loopback parent origin is
  rejected by the security helper. If that happens inside a route, the router contains the throw as
  `500`; validate configuration at startup where possible.
- If the configured origin is valid but does not match the actual Clockify parent, the CSP or bridge
  rejects the iframe interaction. Keep the origin exact instead of broadening it.

## Prove it

Run the verification, UI, and browser-response suites:

```bash
npm test -w @apet97/clockify-addon-sdk -- tests/request-verification.test.ts tests/ui.test.ts tests/perfect-foundations.test.ts
```

In a developer workspace, confirm that a valid component loads, a request without `auth_token`
returns `401`, missing parent-origin wiring returns `503` only after a valid token, messages from a
different origin/source are ignored, and no request URL or credential appears in logs.

## Reference

- [How an add-on works: routes and credentials](../how-an-addon-works.md#routes-and-credentials)
- [Token signature verification](../../addon-sdk/docs/token-validation.md)
- [Browser response security](../../addon-sdk/src/clockify/clockify-security.ts)
- [Component request wrapper](../../addon-sdk/src/clockify/clockify-request-handlers.ts)
- [UI bridge and preference helpers](../../addon-sdk/src/ui/index.ts)
- [UI blocks and page script](../../addon-sdk/src/ui/blocks.ts)
