# Calling Clockify

## Mental model

Inbound verification and outbound authorization are different operations. Verify Clockify's
incoming lifecycle request, persist its installation credential and verified environment context,
then create an outbound client only on the server. Never turn the component query `auth_token` into
an installation credential.

`ClockifyAddonClient` owns the Marketplace-specific add-on endpoints and authenticated generic
transport. It is not the entity model for all Clockify REST resources.

## What Clockify sends

The verified `INSTALLED` payload supplies the installation `authToken`. Verified signed claims can
supply `backendUrl` for the installation's environment or region. Later component JWTs may also
carry service URLs, but their query token remains transient and must not be persisted or reused as
the outbound credential.

Clockify returns a user-scoped token from the add-on token-exchange endpoint and structured data
from the settings endpoints. Other REST responses depend on the path requested by the application.

## What the SDK does

`ClockifyAddonClient` accepts a nonblank token and a `backendUrl`, uses `X-Addon-Token` on every
request, and exposes:

- `exchangeUserToken(userId)` for Marketplace add-on user-token exchange.
- `getSettings(workspaceId)` and `updateSettings(workspaceId, updates)` for structured settings.
- `request(pathSegments, options)` for authenticated generic transport, including query parameters.

Every caller-supplied segment is encoded separately, so a workspace, user, or entity ID containing
`/`, `?`, `#`, or dot-like text cannot escape its segment. Empty, `.` and `..` segments are rejected
before a request is sent.

The client uses manual redirect handling by default. It rejects every HTTP 3xx response and does
not send `X-Addon-Token` to the redirect target. It also rejects `redirect: "follow"` before it
sends the request.

## What your application must do

Load one decrypted installation record by workspace and add-on ID on the server. Its `apiUrl`
comes from the matched payload and its optional `backendUrl` from the signed claims. If an older
record lacks the signed base, obtain a verified value for that installation before making
Marketplace calls.

Set an abort policy and a bounded timeout appropriate for the job. You can set a signal on the
client or pass a signal to `request(pathSegments, options)`. Either signal stops the request and
retry delay. Treat outbound credential and URL selection as installation-scoped data: do not mix
the token from one workspace/add-on record with a URL from another.

Use the separate `clockify-ts-sdk` for entity-specific Clockify resources, typed project/time-entry
operations, CLI behavior, or MCP behavior. Keep `ClockifyAddonClient` at the add-on token exchange,
settings, and generic authenticated transport boundary.

## Smallest correct path

After you load one application-owned installation record, create the client on the server:

```typescript
const client = ClockifyAddonClient.fromInstallation(storedInstallation, {
  timeoutMs: 15_000,
});
```

Then choose only the operation you need:

1. Call `exchangeUserToken(userId)` when Clockify requires a user-scoped add-on token.
2. Call `getSettings(workspaceId)` or `updateSettings(workspaceId, updates)` for add-on settings.
3. Call `request(["addon", "workspaces", workspaceId, "settings"], options)` only when the
   generic transport is the intended boundary. Pass unencoded segments and a `URLSearchParams`
   value in `options.query`; the client encodes both.

For example, suppose the signed `backendUrl` is `https://marketplace.example/api` and the
payload `apiUrl` is `https://entities.example/api`. For workspace `ws-42`:

| Operation                            | Resulting URL                                                     |
| ------------------------------------ | ----------------------------------------------------------------- |
| `client.getSettings("ws-42")`        | `https://marketplace.example/api/addon/workspaces/ws-42/settings` |
| List projects with the entity client | `https://entities.example/api/v1/workspaces/ws-42/projects`       |

Resolve the entity base from that record before giving it to the separate `clockify-ts-sdk`.
The resolver prefers a valid `apiUrl`, falls back to a valid `backendUrl`, and appends `/v1`
if needed. The following import names the entity resolver explicitly in the calling application.

```typescript
import { resolveClockifyApiBaseUrl as resolveClockifyEntityApiBaseUrl } from "@apet97/clockify-addon-sdk";

const entityBase = resolveClockifyEntityApiBaseUrl(storedInstallation);
if (!entityBase) throw new Error("Installation has no valid entity API base");
```

`getSettings()` defaults to `ClockifyStructuredSettingsResponse`. A successful
`updateSettings()` returns parsed JSON or `undefined` for an empty body, including HTTP 204.
Keep the client and its credentials server-side.

## Failure behavior

- Construction rejects a blank token, credential-bearing `backendUrl`, insecure non-loopback HTTP,
  noncanonical loopback spellings, invalid timeout bounds, and invalid attempt counts.
- A non-success HTTP response becomes `ClockifyAddonHttpError` with its status and response body.
- Safe `GET`, `HEAD`, and `OPTIONS` requests may retry network errors, attempt timeouts, and HTTP
  `408`, `429`, `500`, `502`, `503`, or `504` responses up to `maxAttempts`. The body must be
  replayable.
- This client sends a mutation again in one case only. A `429` with either Clockify rate-limit
  message ("Too many requests!" or "Too many requests") proves that Clockify refused the write
  before applying it, so the client resends it through the peer SDK's `resendRefusedWrite`: after a
  pause, at most 10 times. Without the peer SDK, or with a body that cannot be sent twice, it throws
  the refusal. A network error, a timeout, a 5xx response or a `429` with another body does not
  prove that Clockify ignored the write, so the client never resends after one of these. In a job,
  send writes through `writeOnce`, which also checks the job's lease before each resend.
- A client or per-request abort is terminal. Response-body cancellation starts before backoff.
  A failed or pending cancellation does not delay or replace the intended retry.
- A 3xx response is terminal and is not retried. The client never follows it with the add-on token.
- Pass `onRetry` to observe a retry for metrics or logging: it receives `{attempt, delayMs}` plus
  either `status` (a status-based retry) or `error` (a transport or timeout retry). It never affects
  retry behavior, even if it throws.
- An invalid generic path segment fails before fetch; accepted dynamic segments remain within one
  encoded path segment.

## Pagination and rate limits

Use the entity client and the resource’s documented pagination contract for projects, time entries,
and other entity collections. The Marketplace transport appends exactly the supplied segments to
`backendUrl`. It handles confirmed 429s under the [retry policy](#failure-behavior).

## Prove it

Run the complete client contract suite:

```bash
npm test -w @apet97/clockify-addon-sdk -- tests/addon-client.test.ts
```

In an integration environment, capture only redacted request metadata and prove that the request
uses the verified installation's origin, contains `X-Addon-Token`, does not use `Authorization`,
encodes hostile-looking IDs as one segment, retries a read, and does not replay a mutation after an
ambiguous failure.

## Reference

- [How an add-on works: routes and credentials](../how-an-addon-works.md#routes-and-credentials)
- [`ClockifyAddonClient` API](../../addon-sdk/src/client/index.ts)
- [Token and environment validation](../../addon-sdk/docs/token-validation.md)
- [Secure server recipe](../../addon-sdk/docs/secure-server-recipe.md)
- [Marketplace coverage boundary](../maintainers/marketplace-coverage.md)
