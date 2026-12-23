# Components and UI

A component crosses two security boundaries. The server verifies the Clockify-signed user context before it returns content. The browser restricts framing and messaging to the exact Clockify parent. You need both.

Clockify loads the component path in an iframe and adds `auth_token` to the query. The token is short-lived request input, not the installation credential for webhooks or API calls. After verification, the claims can include `workspaceId`, `addonId`, `user`, `workspaceRole`, `language`, `theme`, `backendUrl` and other environment URLs.

`workspaceRole` is `OWNER`, `ADMIN` or `REGULAR_USER`. The token of a team manager says `REGULAR_USER`, like the token of a plain member. To open a page to team managers, serve it to everyone and read the viewer's roles from the user list (`users.list` with `include-roles`): a role `TEAM_MANAGER` names the people of the team in `entities`.

## Serve a verified component

`withClockifyVerifiedComponentRequest()` verifies the single `auth_token`: RS256 signature, issuer, subject, type and required expiration. A missing, duplicate, expired, invalid or context-mismatched token gets `401` before your handler runs.

`createClockifyHtmlResponse()` adds a no-store HTML content type, a restrictive CSP, referrer and MIME protections, and `frame-ancestors`. The generated handler fails closed without a parent origin:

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

- Set `CLOCKIFY_PARENT_ORIGIN` to the exact origin that embeds the component. Never use `*`, add a path or widen the CSP to remove an iframe error.
- Authorize and personalize only with verified claims.
- If the browser needs theme, language or identity, pass a minimal escaped or serialized projection. Never pass the token.
- Keep the query `auth_token` out of logs, persistence, HTML, links, redirects, analytics and browser storage.
- Keep installation tokens, webhook tokens and outbound credentials on the server.

For component text, interpolate `escapeClockifyHtmlText(label)` and return `createClockifyComponentHtmlResponse(html, { parentOrigin })`. Both helpers reject wildcard hosts such as `https://*.example.com`.

## Browser bridge and preferences

Import these from `@apet97/clockify-addon-sdk/ui`. They do not verify tokens.

- `createClockifyBridge()` accepts only an exact HTTPS parent origin, except canonical loopback development. It checks `event.origin` and `event.source`, and sends to that origin only. Call `dispose()` when the component closes.
- `bridge.subscribe(CLOCKIFY_WINDOW_EVENTS.URL_CHANGED, handler)` delivers a string and drops other bodies. Other event bodies are `unknown`. `subscribe` returns an unsubscribe function.
- `applyClockifyTheme()` and `applyClockifyLanguage()` apply verified theme and language values to a document root.
- `formatClockifyDate()` uses your date or time fields, `dateStyle` or `timeStyle`. Without them it uses the medium date style. `createClockifyDateFormatter(locale, options)` reuses one `Intl.DateTimeFormat`.
- `isClockifyAdminRole()` is runtime-neutral, so browser code needs no other Clockify import.

## Pages with UI blocks

`@apet97/clockify-addon-sdk/ui/blocks` renders pages on the server, in the iframe and on [signed link pages](../how-an-addon-works.md#routes-and-credentials). See [UI blocks](../../addon-sdk/docs/api-reference.md#ui-blocks) for all options.

| Block                                             | Behavior                                                                                                                                                                        |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `` html`...` ``                                   | Escapes every value. `unsafeHtml(markup)` is the only way to use markup unchanged.                                                                                              |
| `table()`, `list()`                               | Sort by `order`, then `key`. Show `empty` without rows and `pageSize` rows per page, with the total. A table has a caption and `scope` on each header cell.                     |
| `form()`                                          | Binds labels to fields and links hints and errors with `aria-describedby`. An error starts with "Error:", so color is not the only signal. Results go to an `aria-live` output. |
| `parseForm()`                                     | Checks a submission against the same fields and throws `FormError`. The action or link route answers `400 { errors }`, and the page shows each message at its field.            |
| `secret()`                                        | A field for a saved secret. It shows whether a secret is set, never the value. An empty submission keeps it, and a separate box clears it.                                      |
| `date()`, `file()`, `hidden()`, dropdown `labels` | A day, the text of a file, a record ID, and a choice whose text differs from its value                                                                                          |

- The page handler alone draws the page. After an action succeeds, the script asks the handler for the page again, with the token in the `x-addon-token` header.
- The component token lives 30 minutes, and `pageScript()` does not renew it. An action after that answers `401`, and the page says "Your session expired. Open the page again." `bridge.refreshAddonToken()` asks Clockify for a new token. The kit does not use it, and how the new token arrives is not measured.
- A form without `action` puts its fields in the page query, which `parseQuery()` reads. Several such forms keep each other's fields. `rowPart()` does the same for one page of a long list.
- A refused action changes nothing on the page, so the typed input stays.
- A component or settings path accepts the header only from the add-on's own origin: without `Sec-Fetch-Site: same-origin` it answers `403`, as a view does.
- Serve `pageScript()` as a module asset and `pageStyle` as a style asset. The script submits through the action or link route, so the origin and credential checks apply. Projects from `create-clockify-addon` serve them as `/assets/actions.js` and `/assets/page.css`.

## Failure responses

| Response               | Cause                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `401` (component)      | Verification failed and the handler did not run. Check for a missing or duplicate `auth_token`, expiration, the manifest key and the expected workspace and add-on. A person who opens a `defineAddon` page reads "Your session expired. Open the page again in Clockify."                                                                                                                                                                            |
| `401` (view or action) | The request has no credential                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `403` (component)      | The page is for owners and admins, or the add-on is not active in the workspace. The page says which                                                                                                                                                                                                                                                                                                                                                  |
| `403` (view or action) | The request has a token but another origin, or no same-origin metadata (`Origin` on a POST, `Sec-Fetch-Site: same-origin` on a GET)                                                                                                                                                                                                                                                                                                                   |
| `404 { "error": … }`   | A view, action or page handler let a Clockify call fail because the record does not exist. Clockify answers an unknown or malformed ID with HTTP 400 code 501 (`Project doesn't belong to Workspace`) more often than 404. Both count, and so does a malformed ID that the SDK does not send, through `await isClockifyNotFound(error)` from `@apet97/clockify-addon-sdk/clockify115`. A rate limit, a `5xx` or a lost answer gives `503` (next row). |
| `503`                  | A generated route has a valid token, but `CLOCKIFY_PARENT_ORIGIN` is not set. Or a view, action or page handler let a Clockify call fail on a rate limit, a `5xx` or a lost answer: the reply has `Retry-After`. After a write that Clockify can have applied, the reply is `500`. See [When Clockify fails in a route](production-kit.md#when-clockify-fails-in-a-route).                                                                            |
| `500` (component)      | The handler failed. The page says that the add-on could not show it, and the log has the error                                                                                                                                                                                                                                                                                                                                                        |
| `500`                  | The security helper rejected an invalid, path-bearing, wildcard or insecure parent origin inside a route. Validate configuration at startup.                                                                                                                                                                                                                                                                                                          |

A valid origin that is not the real Clockify parent makes the CSP or the bridge reject the iframe. Keep the origin exact.

To test a view or action, call `emulateAddon(...).sendFromComponent(path, { method, body })`, which sends what the page sends. A generated Node project wraps it as `twin.call` in `tests/twin.ts`.

## Prove it

```bash
npm test -w @apet97/clockify-addon-sdk -- tests/request-verification.test.ts tests/ui.test.ts tests/perfect-foundations.test.ts
```

In a developer workspace, confirm that:

- a valid component loads
- a request without `auth_token` gets `401`
- a missing parent origin gives `503` only after a valid token
- messages from another origin or source are ignored
- no URL or credential appears in logs

## Reference

- [Token signature verification](../../addon-sdk/docs/token-validation.md)
- [Browser response security](../../addon-sdk/src/clockify/clockify-security.ts)
- [Component request wrapper](../../addon-sdk/src/clockify/clockify-request-handlers.ts)
- [UI bridge and preference helpers](../../addon-sdk/src/ui/index.ts)
- [UI blocks and page script](../../addon-sdk/src/ui/blocks.ts)
