# Token Signature Verification

Clockify signs every token as an RS256 JWT.

## Example

```typescript
import {
  createClockifySignatureParser,
  getClockifyEnvironmentContext,
  verifyClockifyWebhookRequest,
} from "@apet97/clockify-addon-sdk";

const parser = createClockifySignatureParser("my-addon-key");

// In your webhook route handler:
const result = await verifyClockifyWebhookRequest(parser, request, {
  expectedEventType: "NEW_TIME_ENTRY",
  expectedWorkspaceId: "workspace-id-from-your-route-or-storage",
  expectedAddonId: "addon-id-from-installation",
  expectedWebhookAuthToken: "stored-token-for-this-webhook",
});

if (!result.ok) {
  return { status: 401, body: "Unauthorized" };
}

const env = getClockifyEnvironmentContext(result.claims);
console.log("Clockify API URL:", env.backendUrl);
```

## Validation rules

The signature parser checks that:

1. `alg` is exactly `RS256`.
2. The issuer is exactly `clockify`.
3. The subject equals the manifest `key` (`addonKey`).
4. The `type` claim is exactly `addon`.
5. An `exp` claim, when present, has not expired.

Each helper decides whether a missing `exp` passes. A supplied expired `exp` always fails.

| Helper                                                                        | `requireExpiration` default                                                                        |
| ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `ClockifySignatureParser.parseClaims()`                                       | Does not require `exp`                                                                             |
| `verifyClockifyComponentRequest()`                                            | `true`: component tokens are interactive and short-lived                                           |
| `verifyClockifyLifecycleRequest()`, `withClockifyInstalledLifecycleRequest()` | `false` for the lifecycle header JWT. Set `{ requireExpiration: true }` to reject a missing `exp`. |
| `verifyClockifyWebhookRequest()`, `verifyClockifyRequest()`                   | Does not require `exp`                                                                             |
| `verifyClockifyToken()`                                                       | Set `requireExpiration` yourself                                                                   |

The `INSTALLED` body's `authToken` is a separate credential for later API calls.

`createClockifySignatureParser(addonKey)` uses Clockify's published platform public key. Pass `{ publicKey }` only for a non-production Clockify environment with another signing key. To pin or inspect the key, use `CLOCKIFY_PLATFORM_PUBLIC_KEY_PEM` and `CLOCKIFY_PLATFORM_PUBLIC_KEY_SHA256` (SHA-256 of the DER/SPKI encoding). The parser verifies tokens only. It stores no secrets and sends nothing.

## Measured Claims

Measured on developer.clockify.me on 2026-12-20, with an add-on that the workspace owner installed by link (clockify-ts-sdk `spec/evidence/recordings/addon-token.json`):

| Token                                                                      | Claims                                                                                                                                              | Lifetime (`exp - iat`)      |
| -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| Installation token (`INSTALLED` body `authToken`, sent as `X-Addon-Token`) | `addonId`, `backendUrl`, `exp`, `iat`, `iss`, `jti`, `locationsUrl`, `ptoUrl`, `reportsUrl`, `screenshotsUrl`, `sub`, `type`, `user`, `workspaceId` | 3,153,600,000 s (100 years) |
| Component token (`auth_token` query parameter, owner)                      | The same, plus `language`, `theme`, `workspaceRole` (`OWNER`)                                                                                       | 1,800 s (30 minutes)        |

- The lifecycle tokens of `INSTALLED`, `STATUS_CHANGED`, `SETTINGS_UPDATED` and `DELETED` and the webhook tokens (`Clockify-Signature`) carried `addonId`, `exp`, `iat`, `iss`, `jti`, `sub`, `type` and `workspaceId`, and no `workspaceRole` (measured on 2026-12-23 with one installation).
- The installation token's `user` is the `addonUserId` of the `INSTALLED` body. It is the add-on's own user, not the installer (`asUser`), and not a member in the workspace's user list. The kit's `INSTALLED` handler rejects a token whose `user` differs from `addonUserId`.
- The component token's `user` equals the `userId` query parameter of the iframe. The iframe URL carries `auth_token`, `userId` and `initialUrl`.
- Neither token carried `timezone`, a plan or `apiUrl`. Without `timezone`, `ctx.timeZone` is `UTC`. When a handler needs the viewer's zone, `viewerCalendar(ctx.clockify, ctx.claims)` reads it from the profile.
- The developer host signs `backendUrl` as `https://developer.clockify.me/api` and `reportsUrl` as `https://developer.clockify.me/report`, without `/v1`. `serviceOrigins` accepts both forms.
- The installation token works only after the answer to `INSTALLED`: a call before it answers 401 with code 4017 (`Token is not valid`), and a call 1 to 2 ms after it answered 200 (measured on 2026-12-22 with two installations). While the add-on is disabled, each call answers 401 with code 4017 too. The same token works again when it is enabled.
- A missing scope answers 401 with code 401, and the message names the scope: `Addon with id … does not have permission PROJECT_READ.` Another try gets the same answer.
- Uninstall revokes the installation token at once: calls answer 401 with code 4017 (`Token is not valid`). A reinstall sends a new token with a new `addonId` and the same `user`. Store the new token from `INSTALLED`, and never key data by `addonId` alone: after a reinstall nothing finds it. A key of `workspace_id` and `addon_id` is right for rows that belong to one installation: the `/define` runtime deletes them at uninstall.
- `workspaceRole` is `OWNER`, `ADMIN` or `REGULAR_USER` (`ClockifyWorkspaceRole`). A team manager and a plain member both get `REGULAR_USER`. This was measured on the user tokens that the installation token gets for one person (clockify-ts-sdk `spec/evidence/recordings/addon-user-tokens.json`).

## Documented token locations

Use these constants for the Marketplace wire names. Use `getClockifyHeader(headers, name)` for case-insensitive header lookup and `getClockifyQueryParam(query, name)` for component query tokens.

| Purpose                                | SDK constant                         | Wire name                     | Request helper                     |
| -------------------------------------- | ------------------------------------ | ----------------------------- | ---------------------------------- |
| Webhook signature JWT                  | `ClockifyHeaders.SIGNATURE`          | `clockify-signature`          | `verifyClockifyWebhookRequest()`   |
| Webhook event type                     | `ClockifyHeaders.WEBHOOK_EVENT_TYPE` | `clockify-webhook-event-type` |                                    |
| Lifecycle signature JWT                | `ClockifyHeaders.LIFECYCLE_TOKEN`    | `x-addon-lifecycle-token`     | `verifyClockifyLifecycleRequest()` |
| Clockify API token                     | `ClockifyHeaders.ADDON_TOKEN`        | `x-addon-token`               |                                    |
| Component user token (query parameter) | `ClockifyQueryParams.AUTH_TOKEN`     | `auth_token`                  | `verifyClockifyComponentRequest()` |

The `@deprecated` aliases `verifyComponentToken`, `verifyLifecycleToken` and `verifyWebhookToken` are the same functions as the three helpers above.

## Webhook and lifecycle requests

The helpers return a typed result and do not throw. `verifyClockifyWebhookRequest()` also checks:

- The event header equals `expectedEventType`, which is required.
- The signed `workspaceId` and `addonId` are not blank.
- They equal `expectedWorkspaceId` and `expectedAddonId`, when you supply these.
- The `clockify-signature` header equals the stored webhook `authToken`, which is required.

A plain JavaScript caller that omits the event type or the stored token gets a typed failure. Use `verifyClockifyRequest()` only for a custom signature header, event or context policy.

The lifecycle and component helpers read their header or query parameter. They reject duplicate `x-addon-lifecycle-token` headers and duplicate `auth_token` parameters.

The lifecycle helpers refuse a token with a `workspaceRole`, with the reason `invalid-token`. Clockify signs every token of an add-on with one key, and puts the component token into the address of the page. So each person who opens a page has a token with a valid signature, and could otherwise change the settings or remove the installation with it. Only the component token has a role.

| Wrapper                                   | Behavior                                                                                                                                                                                                                                                       |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `withClockifyVerifiedRequest()`           | Returns `401` for any failed verification                                                                                                                                                                                                                      |
| `withClockifyVerifiedComponentRequest()`  | Verifies `auth_token` and passes the claims to the handler                                                                                                                                                                                                     |
| `withClockifyVerifiedLifecycleRequest()`  | Verifies `X-Addon-Lifecycle-Token` and passes the claims to the handler                                                                                                                                                                                        |
| `withClockifyInstalledLifecycleRequest()` | Also requires the installed body shape and matches the payload `workspaceId` and `addonId` to the claims                                                                                                                                                       |
| `withClockifyVerifiedWebhookRequest()`    | Requires `expectedEventType` and exactly one token source: a fixed `expectedWebhookAuthToken` or `getExpectedWebhookAuthToken({ workspaceId, addonId, eventType })`. The lookup runs only after the JWT, the event and the nonblank installation context pass. |

For component and lifecycle routes:

```typescript
import {
  clockifyLifecyclePayloadMatchesClaims,
  createClockifySignatureParser,
  isClockifyInstalledLifecyclePayload,
  isClockifyAdminRole,
  resolveClockifyApiBaseUrl,
  resolveClockifyReportsBaseUrl,
  verifyClockifyComponentRequest,
  verifyClockifyLifecycleRequest,
} from "@apet97/clockify-addon-sdk";

const parser = createClockifySignatureParser("my-addon-key");

const componentResult = await verifyClockifyComponentRequest(parser, request);
if (!componentResult.ok) {
  return { status: 401, body: "Unauthorized" };
}

if (!isClockifyAdminRole(componentResult.claims.workspaceRole)) {
  return { status: 403, body: "Admins only" };
}

const apiBase = resolveClockifyApiBaseUrl({ backendUrl: componentResult.claims.backendUrl });
const reportsBase = resolveClockifyReportsBaseUrl({
  reportsUrl: componentResult.claims.reportsUrl,
});

// verifyClockifyComponentRequest reads the "auth_token" query parameter.
// Capture hosts from verified claims, but keep installation authToken values server-side.

const lifecycleResult = await verifyClockifyLifecycleRequest(parser, request);
if (!lifecycleResult.ok) {
  return { status: 401, body: "Unauthorized" };
}

if (
  !isClockifyInstalledLifecyclePayload(request.body) ||
  !clockifyLifecyclePayloadMatchesClaims(request.body, lifecycleResult.claims)
) {
  return { status: 401, body: "Unauthorized" };
}
```

The request helpers expect an `AddonRequest` with a `URLSearchParams` `query`, as the SDK adapters produce. If you hold the raw token string, call `verifyClockifyToken(parser, token, options)`.

The lifecycle body guards check the documented payload shape and bind it to verified claims. Do this before you store installation data or webhook tokens. After `clockifyLifecyclePayloadMatchesClaims()` returns true, TypeScript treats `workspaceId` and `addonId` in the claims as required strings.

## Environments and regions

Clockify issues tokens for different environments and regions. Never hardcode API, reports, locations or screenshots hosts. Read them from the verified claims, or call `getClockifyEnvironmentContext(claims)`, which also returns `ptoUrl` when Clockify includes it. A missing claim stays `undefined`: the SDK has no fallback production URL.

`apiUrl` comes from the verified `INSTALLED` payload and is stored in `ClockifyInstallationContext`. `backendUrl` is a signed JWT claim.

- `resolveClockifyApiBaseUrl({ apiUrl, backendUrl })` gives the `/v1` entity REST base. The first valid `apiUrl` wins. Without one, it tries `backendUrl`. It trims trailing slashes and appends `/v1` only when missing.
- `resolveClockifyReportsBaseUrl({ reportsUrl })` gives the reports base. Never derive the reports host from the API host.
- Both accept absolute HTTPS URLs, and HTTP only for `localhost`, `127.0.0.1` and `[::1]`. They return `undefined` when no valid candidate remains: a malformed or relative value, credentials, a query, a fragment, another scheme or non-loopback HTTP.

Marketplace `/addon/...` paths use another base. `ClockifyAddonClient` requires that verified `backendUrl`, and `apiUrl` cannot replace it. Retain the verified `backendUrl` separately from `apiUrl` in the same installation record, and store both in one write.
