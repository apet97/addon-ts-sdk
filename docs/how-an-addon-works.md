# How a Clockify Add-on Works

## The three owners

| Owner              | Responsibility                                                                                                                         |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| Clockify           | Reads the manifest, shows components, sends lifecycle events and webhooks, and issues tokens.                                          |
| SDK                | Builds and validates the manifest, routes requests, verifies what Clockify signs, enforces limits and gives runtime helpers.           |
| Add-on application | Hosts the endpoint, keeps the installation credentials, holds the UI and business logic, calls Clockify and cleans up after uninstall. |

The SDK guards the boundary of the add-on. It does not deploy the application, choose its database or
hold its business logic. With `defineAddon`, the SDK also keeps the installations and removes their rows.

## The request lifecycle

1. Clockify reads `GET /manifest`. The manifest names the routes. Its schema is `1.2`, `1.3`, `1.4`,
   `1.5`, `1.5.1` or `1.6`; a spec and `defineAddon` use `1.6` by default.
2. At installation, Clockify sends `INSTALLED`. Verify it and save the installation and webhook credentials.
3. To show a component, Clockify opens its URL with an `auth_token`. Verify the token, then return HTML
   for the frame, with the exact parent origin.
4. For a change, Clockify sends a webhook. Verify it. [Do its work once](guides/webhooks-and-idempotency.md),
   although Clockify can send it again.
5. Call Clockify from the server, with the stored credential and the service URLs of the verified claims.
6. At uninstall, Clockify sends `DELETED`. Delete what the add-on keeps for that workspace.

`defineAddon` does the verification and the storage in steps 2 to 6. You write the handlers.

## Routes and credentials

| Boundary          | Route or wire value                                    | Contract                                                                                              |
| ----------------- | ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| Manifest          | `GET /manifest`                                        | Public. Serves the validated manifest.                                                                |
| Component         | `auth_token` query value                               | User context that Clockify signs. Verify it before you return the HTML.                               |
| Lifecycle         | `X-Addon-Lifecycle-Token` header                       | Installation context that Clockify signs. Verify it, and match the IDs of the payload to its claims.  |
| Webhook           | `clockify-signature` and `clockify-webhook-event-type` | Verify the signature, the event, the installation and the stored webhook token before you process it. |
| Outbound API call | `X-Addon-Token` header                                 | Send the installation credential only from the server, and only to a Clockify URL of the claims.      |

Clockify places the component `auth_token` transiently in the iframe query URL. Verify it before you
return the content. It must not be logged, persisted, or re-emitted in HTML, links or redirects.

Installation and webhook credentials remain server-side. Do not copy them into logs, browser storage,
documents, error messages or other services.

## Storage lifecycle

The installation record of a workspace and add-on holds the installation credential, the `apiUrl` of
the payload, the signed `backendUrl` when there is one, the ID of the add-on user, the time of the
installation (`installedAt`, which your side sets) and the webhook token of each route.

To verify a webhook, look up the expected token by the verified workspace and add-on, then by event
and path. A spec project with a database encrypts the tokens with `ADDON_KEY`. Around your own
durable store, put `wrapClockifyInstallationStoreWithEncryption`.

A store deletes by generation only when the caller gives `installedAt`. Clockify's `DELETED` payload
has no generation, so `defineAddon` deletes the record of that workspace and add-on without one. Do not
make an `installedAt` from the payload.

## Runtime boundary

In a spec project, `src/generated/addon.ts` holds the `defineAddon` definition, and `src/index.ts`
starts it: `serve` of `runtime/node`, or the export of `runtime/worker`. It does not start without
`CLOCKIFY_PARENT_ORIGIN`.

An add-on that you build without `defineAddon` goes to `createNodeHttpAddonServer`, to
`handleFetchRequest` or to `createExpressAddonHandler`. With Express, the host parses bodies and limits
their size.

## Failure model

These are the statuses that the SDK itself answers. A guide adds only the details of its topic.

- `400 Bad Request`: an adapter cannot read the request, such as its target, its length or its body.
  Also a signed webhook whose body does not fit its event.
- `401 Unauthorized`: the credential of a component, lifecycle or webhook request is missing, duplicate,
  invalid or of another context. Missing expected webhook tokens give this answer before the handler runs.
- `403 Forbidden`: a `defineAddon` webhook, page or action of an installation that is not active, a
  route for admins that a member calls, or a
  [view or action request that does not come from the add-on's own page](guides/components-and-ui.md#failure-responses).
- `404 Not Found`: no route has the path.
- `405 Method Not Allowed`: the path has no route for the method. The answer has an `Allow` header.
- `413 Payload Too Large`: the body is above the limit of the Node or Fetch adapter.
- `500 Internal Server Error`: a handler, a middleware or an adapter failed.
- `503 Service Unavailable` with `Retry-After`: Clockify limited or did not answer a call of a
  `defineAddon` page, action, link or feed. See
  [When Clockify fails in a route](guides/production-kit.md#when-clockify-fails-in-a-route).
- `503 Service Unavailable`: a `defineAddon` add-on shuts down, or Clockify must send a delivery again.
  A Worker that cannot start, for example without its parent origin, answers every request so.

See [Routing and Middleware](../addon-sdk/docs/routing.md) for dispatch and adapters, and
[Token Signature Verification](../addon-sdk/docs/token-validation.md) for the credentials.

## Next steps

- [Start a project](getting-started.md)
- [Build and register the manifest](guides/manifest-and-registration.md)
- [Keep the installation state](guides/installation-and-storage.md)
- [Serve a verified component](guides/components-and-ui.md)
- [Verify webhooks and do their work once](guides/webhooks-and-idempotency.md)
- [Call Clockify from the server](guides/calling-clockify.md)
- [Deploy and operate the add-on](guides/deployment-and-operations.md)
- [Find a failure by its boundary](guides/troubleshooting.md)
