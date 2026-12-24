# Troubleshooting

Find the first boundary that failed: configuration, routing and body, credential verification, application setup, iframe policy, storage or idempotency. An HTTP status is not enough: find out whether your handler ran before you change code or a security check.

## Find the failure

1. Start the application with an explicit `PUBLIC_BASE_URL` and inspect `GET /manifest`.
2. Confirm that the failing request's pathname and method match a declared descriptor.
3. Confirm the token location and the expected installation and event context. Do not print the value.
4. Find out whether the wrapper returned `401` before your handler, or the handler chain returned `503` for incomplete setup.
5. Check body-limit ownership, then iframe origin and CSP, then durable store state, then lease state.
6. Run the focused test and the same request in a developer workspace again.

Record a non-secret correlation ID, the runtime, method, pathname without query, status, whether the handler ran and a redacted error category. Never log or paste full URLs, headers, bodies, tokens, signatures or stored records. Reproduce on the same runtime and store topology as production: a single-process test does not prove distributed leases or durable storage.

[How an add-on works](../how-an-addon-works.md#routes-and-credentials) shows each request and its credential.

## Symptoms

| Symptom                                | Cause                                                                                                                                                                                       | Action                                                                                                                                                             |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Startup or manifest fails              | `PUBLIC_BASE_URL` is missing, malformed, has credentials or is not HTTPS. A request-derived origin needs a local opt-in and a canonical loopback URL.                                       | Set the real HTTPS origin. Use `ALLOW_LOCAL_REQUEST_ORIGIN=true` only for loopback development.                                                                    |
| Component `401`                        | `auth_token` is missing, duplicated, expired, invalid, for another manifest key or for another context. Your handler did not run.                                                           | Fix the request or the expected context. Do not bypass verification or store the query token.                                                                      |
| Lifecycle `401`                        | `X-Addon-Lifecycle-Token` failed, the payload shape is wrong, or its `workspaceId` or `addonId` differs from the claims                                                                     | Check header forwarding, expiration, key, payload shape and IDs before you store anything                                                                          |
| Settings `400`                         | A saved value does not fit the manifest, or the manifest has no such setting. The earlier settings stay, and `onError` got the setting and the reason.                                      | Save a value that fits, or let the setting in the manifest take the value.                                                                                         |
| Webhook `400`                          | The body is signed, but the SDK does not know its form. No handler ran, and `onError` got the reason. Clockify documents repeats of it for up to 73 hours.                                  | Update the SDK in this time. In a test, send the form of a webhook: a rate is a number there, and an object in the API.                                            |
| Webhook `401`                          | Signature, event or context failed, or `getExpectedWebhookAuthToken` found no token                                                                                                         | Look up the token by verified workspace, add-on, event and route. Missing token storage is `401`, not `503`.                                                       |
| Page, view or action `403`             | The installation is not active, the route is for admins, or a view or action request did not come from the add-on's own page.                                                               | See [Failure responses](components-and-ui.md#failure-responses).                                                                                                   |
| `404`                                  | No exact path and no `:name` path matches. There are no prefix or wildcard routes.                                                                                                          | Compare the served manifest with the registered paths. Route prefixes in the host.                                                                                 |
| `405`                                  | The path exists, the method is wrong. `Allow` lists the accepted methods.                                                                                                                   | Send the descriptor's method or fix the registration. Do not add a route to hide a caller error.                                                                   |
| `413`                                  | A Node or Fetch body exceeded `maxBodyBytes`. Express limits belong to the host parser.                                                                                                     | Check the payload size and the one body owner. Raise the limit only after a safety review.                                                                         |
| `500`                                  | A handler, router or adapter threw, or an invalid parent origin reached `createClockifyHtmlResponse`                                                                                        | Read the redacted `onError` report. Validate configuration at startup.                                                                                             |
| `503` on a verified route              | Parent origin, installation store or webhook processing is missing, or another attempt holds the webhook lease. With `Retry-After`: Clockify limited or did not answer a call of the route. | Complete the wiring. Keep invalid credentials at `401`. For `Retry-After`, see [When Clockify fails in a route](production-kit.md#when-clockify-fails-in-a-route). |
| Iframe refused or bridge messages lost | `CLOCKIFY_PARENT_ORIGIN`, `frame-ancestors`, the real parent origin or the message source differ. A path, wildcard, wrong environment or insecure origin fails.                             | Use the exact Clockify origin in `createClockifyHtmlResponse` and `createClockifyBridge`                                                                           |
| Webhook reports `duplicate`            | Another owner holds the lease, or the key is completed. Your callback did not run.                                                                                                          | Keep the event key. With `distinguishInProgress` and `claimState`, retry an active duplicate and acknowledge a completed one.                                      |
| Webhook keeps retrying                 | The callback threw or returned 429 or 5xx, so `runClockifyIdempotentWebhook` released the lease. The lease can also expire first.                                                           | Fix the failure, size the lease, and prove owner-conditional atomic store operations                                                                               |
| Delete returns `stale`                 | Your `installedAt` does not match, so a newer installation stays                                                                                                                            | Keep the newer record. Do not retry it as an unconditional delete.                                                                                                 |
| A newer installation vanished          | The `DELETED` payload has no `installedAt`, so deletion is unconditional                                                                                                                    | Do not invent a generation. Use a trusted correlation, else reconcile or reinstall and document the limit.                                                         |

A `401` for every page, lifecycle event or webhook has its cause in the log, or in your `onError`:

- `A request was refused: …`: the public key or the add-on key is wrong, or the add-on could not check the token. The line comes once an hour for each cause. An expired token and a text that is no token give no line.
- `A signed webhook was refused: its token is not the stored one.`: the next `INSTALLED` of that workspace stores the current tokens. The line names the workspace.
- `getExpectedWebhookAuthToken returned no stored token.`: the add-on does not know the installation or this webhook of it.

## Prove it

Replay the local request shapes and run the focused tests:

```bash
npm run test:replay
npm test -w @apet97/clockify-addon-sdk -- tests/router.test.ts tests/request-verification.test.ts tests/adapters.test.ts tests/installation-store.test.ts tests/webhook-idempotency.test.ts
```

For a deployed failure, repeat with sanitized inputs in a developer workspace. Record the source SHA, runtime, manifest response, status sequence and whether the handler ran.

## Reference

- [How an add-on works: failure model](../how-an-addon-works.md#failure-model)
- [Manifest and registration](manifest-and-registration.md)
- [Installation and storage](installation-and-storage.md)
- [Components and UI](components-and-ui.md)
- [Webhooks and idempotency](webhooks-and-idempotency.md)
- [Deployment and operations](deployment-and-operations.md)
- [Routing and middleware](../../addon-sdk/docs/routing.md)
- [Token signature verification](../../addon-sdk/docs/token-validation.md)
