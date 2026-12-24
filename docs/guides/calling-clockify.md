# Calling Clockify

Call Clockify only from the server, with the installation credential. Verify the incoming lifecycle request and store its credential and verified context first. Answer `INSTALLED` before the first call: until then Clockify refuses the token with 401. Never turn the component `auth_token` into an installation credential.

`ClockifyAddonClient` calls the Marketplace add-on endpoints and gives a generic authenticated transport. For projects, time entries and other entity operations, CLI behavior or MCP behavior, use `clockify-ts-sdk`.

## Create the client

The verified `INSTALLED` payload supplies the installation `authToken` and `apiUrl`. The signed claims can supply `backendUrl` for the installation's environment or region. Load one decrypted record by workspace and add-on ID, and never mix the token of one installation with a URL of another. If an old record has no `backendUrl`, get a verified value before you make Marketplace calls.

```typescript
const client = ClockifyAddonClient.fromInstallation(storedInstallation, {
  timeoutMs: 15_000,
});
```

The client needs a nonblank token and a `backendUrl`, and sends `X-Addon-Token` on every request. Set a bounded timeout. To abort, set a `signal` on the client or pass one to `request()`. Either signal stops the request, the retry delay and the body that you read from `request()`. For `request()`, `timeoutMs` covers the time until the headers arrive: give a signal to bound the body too.

| Method                                 | Use                                                                                                  |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `exchangeUserToken(userId)`            | Get a user-scoped add-on token                                                                       |
| `getSettings(workspaceId)`             | Read structured settings (`ClockifyStructuredSettingsResponse` by default)                           |
| `updateSettings(workspaceId, updates)` | Write settings. Returns parsed JSON, or `undefined` for an empty body, HTTP 204 included.            |
| `request(pathSegments, options)`       | Generic authenticated transport. Pass unencoded segments and a `URLSearchParams` in `options.query`. |

The client encodes every segment, so an ID with `/`, `?`, `#` or dot-like text stays in its segment. It rejects empty, `.` and `..` segments before it sends the request.

## Which URL a call uses

Example for workspace `ws-42`, with signed `backendUrl` `https://marketplace.example/api` and payload `apiUrl` `https://entities.example/api`:

| Operation                            | URL                                                               |
| ------------------------------------ | ----------------------------------------------------------------- |
| `client.getSettings("ws-42")`        | `https://marketplace.example/api/addon/workspaces/ws-42/settings` |
| List projects with the entity client | `https://entities.example/api/v1/workspaces/ws-42/projects`       |

The client appends your segments to `backendUrl`. For the entity client, resolve the base from the record. A valid `apiUrl` wins, then a valid `backendUrl`, and `/v1` is appended if missing:

```typescript
import { resolveClockifyApiBaseUrl as resolveClockifyEntityApiBaseUrl } from "@apet97/clockify-addon-sdk";

const entityBase = resolveClockifyEntityApiBaseUrl(storedInstallation);
if (!entityBase) throw new Error("Installation has no valid entity API base");
```

## Failures and retries

| Case                                                                                                                            | Behavior                                                                                                                                                                                                           |
| ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Blank token, `backendUrl` with credentials, non-loopback HTTP, noncanonical loopback spelling, invalid timeout or attempt count | The constructor throws                                                                                                                                                                                             |
| Non-success response                                                                                                            | `ClockifyAddonHttpError` with the status and the response body                                                                                                                                                     |
| `GET`, `HEAD` or `OPTIONS`: network error, attempt timeout, `408`, `429`, `500`, `502`, `503`, `504`                            | Retried up to `maxAttempts`. The body must be replayable.                                                                                                                                                          |
| Write refused with a `429` "Too many requests!" or "Too many requests"                                                          | Clockify did not apply it. The client resends it with the peer SDK's `resendRefusedWrite`, after a pause, at most 10 times. Without the peer SDK, or with a body that cannot be sent twice, it throws the refusal. |
| Start or stop of a timer, or delete of an invoice line, refused with such a `429`                                               | Sent once. These writes do not name the record that they change, and after a pause that can be another timer or line. The error says which record to read first.                                                   |
| Write with a network error, timeout, 5xx or a `429` with another body                                                           | Never resent: Clockify could have applied it                                                                                                                                                                       |
| Abort from the client or request signal                                                                                         | Terminal                                                                                                                                                                                                           |
| Any 3xx                                                                                                                         | Terminal. The client uses manual redirects and never sends the token to the target. It rejects `redirect: "follow"`.                                                                                               |

- In a job, send writes through `writeOnce`, which also checks the job's lease before each resend.
- The client cancels a response body before the backoff. A failed or pending cancellation does not delay or replace the retry.
- `onRetry` receives `{attempt, delayMs}` with `status` or `error`, for metrics. It reports reads only, not the resends of refused writes. It never changes the retry, even if it throws.
- For pagination, use the entity client and the documented contract of the resource.

## Prove it

```bash
npm test -w @apet97/clockify-addon-sdk -- tests/addon-client.test.ts
```

In an integration environment, capture redacted request metadata. Confirm that a request uses the verified origin, and sends `X-Addon-Token` and no `Authorization`. Confirm that hostile IDs are encoded as one segment. Confirm that a read is retried and that a write is not repeated after an ambiguous failure.

## Reference

- [How an add-on works: routes and credentials](../how-an-addon-works.md#routes-and-credentials)
- [`ClockifyAddonClient` source](../../addon-sdk/src/client/index.ts)
- [Token and environment validation](../../addon-sdk/docs/token-validation.md)
- [Secure server recipe](../../addon-sdk/docs/secure-server-recipe.md)
- [Marketplace coverage boundary](../maintainers/marketplace-coverage.md)
