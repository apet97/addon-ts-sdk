# Token Signature Verification

All tokens signed by Clockify are JWT tokens signed with the **RS256** algorithm. The signature
parser validates the token cryptographically, pins the accepted algorithm to `RS256`, and checks for
required claims.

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

## Validation Constraints

The signature parser checks that:

1. JWT `alg` is exactly `RS256`.
2. Issuer is exactly `clockify`.
3. Subject matches the manifest `key` / `addonKey`.
4. Type claim is exactly `addon`.
5. An `exp` claim, when present, has not expired.

`ClockifySignatureParser.parseClaims()` does not require an `exp` claim by itself.
`verifyClockifyComponentRequest()` defaults `requireExpiration` to `true`, so its normal request
path rejects a missing expiration as well as an expired token — component tokens are interactive
and short-lived. `verifyClockifyLifecycleRequest()` and `withClockifyInstalledLifecycleRequest()`
default `requireExpiration` to `false` for the **lifecycle header JWT**. A supplied expired
`exp` fails verification. Set `{ requireExpiration: true }` to reject a missing `exp` as well.
The matched `INSTALLED` body's `authToken` is a separate credential for subsequent API calls.
The webhook
verifier requires nonblank signed installation context but does not add a missing-expiration
requirement; an expired `exp`, if supplied, still fails signature parsing. Low-level callers can set
`requireExpiration` on `verifyClockifyToken()`.

The parser verifies tokens only; it does not store secrets or perform transport. The separate
`ClockifyAddonClient` uses a server-held installation token for Marketplace-specific token
exchange, structured settings, and generic authenticated requests with `X-Addon-Token`.

`createClockifySignatureParser(addonKey)` uses Clockify's published platform public key by default.
Pass `{ publicKey }` only when targeting a non-production Clockify environment with a different
signing key. The SDK also exports `CLOCKIFY_PLATFORM_PUBLIC_KEY_PEM` and
`CLOCKIFY_PLATFORM_PUBLIC_KEY_SHA256` (the SHA-256 of the key's DER/SPKI encoding) for applications
that need to pin or inspect the key directly.

## Measured Claims

Measured on developer.clockify.me on 2026-12-20 with an add-on installed by link by the workspace owner
(clockify-ts-sdk `spec/evidence/recordings/addon-token.json`):

| Token                                                                      | Claims                                                                                                                                              | Lifetime (`exp - iat`)      |
| -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| Installation token (`INSTALLED` body `authToken`, sent as `X-Addon-Token`) | `addonId`, `backendUrl`, `exp`, `iat`, `iss`, `jti`, `locationsUrl`, `ptoUrl`, `reportsUrl`, `screenshotsUrl`, `sub`, `type`, `user`, `workspaceId` | 3,153,600,000 s (100 years) |
| Component token (`auth_token` query parameter, owner)                      | the same, plus `language`, `theme`, `workspaceRole` (`OWNER`)                                                                                       | 1,800 s (30 minutes)        |

- The installation token's `user` is the `addonUserId` of the `INSTALLED` body: the add-on's own user, not `asUser`
  (the installer), and not a member in the workspace's user list. The kit's `INSTALLED` handler rejects a token whose
  `user` differs from `addonUserId`.
- The component token's `user` equals the iframe's `userId` query parameter. The iframe URL carries `auth_token`,
  `userId` and `initialUrl`.
- Neither token carried `timezone`, a plan or `apiUrl`. Without `timezone`, `ctx.timeZone` is `UTC`; when a
  handler needs the viewer's zone, `viewerCalendar(ctx.clockify, ctx.claims)` reads it from the profile.
- The developer host signs `backendUrl` as `https://developer.clockify.me/api` and `reportsUrl` as
  `https://developer.clockify.me/report`, without `/v1`; `serviceOrigins` accepts both forms.
- Uninstalling revokes the installation token at once: calls answer 401 with code 4017 (`Token is not valid`). A
  reinstall sends a new token with a new `addonId` and the same `user`; store the new one from `INSTALLED` and never
  key data by `addonId`.
- Other roles' component tokens were not measured: opening the component as another role needs that user's login.

## Documented Token Locations

The SDK exports constants for the Marketplace wire names so routes do not hardcode subtly different
header spellings:

| Purpose                          | SDK constant                         | Wire name                     |
| -------------------------------- | ------------------------------------ | ----------------------------- |
| Webhook signature JWT            | `ClockifyHeaders.SIGNATURE`          | `clockify-signature`          |
| Webhook event type               | `ClockifyHeaders.WEBHOOK_EVENT_TYPE` | `clockify-webhook-event-type` |
| Lifecycle signature JWT          | `ClockifyHeaders.LIFECYCLE_TOKEN`    | `x-addon-lifecycle-token`     |
| Clockify API token               | `ClockifyHeaders.ADDON_TOKEN`        | `x-addon-token`               |
| Component user token query param | `ClockifyQueryParams.AUTH_TOKEN`     | `auth_token`                  |

Use `getClockifyHeader(headers, name)` for case-insensitive request header lookup and
`getClockifyQueryParam(query, name)` for component query tokens.

## Webhook and Lifecycle Requests

`verifyClockifyWebhookRequest()` validates the JWT and asserts the Marketplace invariants that are
easy to miss:

- webhook event header matches the expected event
- signed `workspaceId` and `addonId` are nonblank
- token context matches `expectedWorkspaceId` and `expectedAddonId` when the caller supplies them
- required stored webhook `authToken` matches the `clockify-signature` header

Use `verifyClockifyWebhookRequest()` for webhook routes because it requires `expectedEventType`.
The raw verifier also requires a fixed, nonblank `expectedWebhookAuthToken`; it rejects valid signed
tokens that do not contain nonblank `workspaceId` and `addonId` installation claims.
`verifyClockifyRequest()` remains available as a lower-level helper for advanced cases that need a
custom signature-header, event, or context policy. It does not require expiration presence.
Plain JavaScript callers that omit `expectedEventType` or the fixed stored webhook token receive a
typed failure result rather than an accidentally permissive verification result.

Lifecycle and component routes are served by `verifyClockifyLifecycleRequest()` and
`verifyClockifyComponentRequest()`, which read the `x-addon-lifecycle-token` header and the
`auth_token` query parameter automatically (shown below). They reject duplicate lifecycle-token
headers or duplicate `auth_token` query parameters instead of accepting an arbitrary first value.

The helper returns a typed result instead of throwing, so applications can keep their own logging and
response policy. `withClockifyVerifiedRequest()` is a small convenience wrapper that returns `401`
for any failed verification.

For common route shapes, use the narrower wrappers:

- `withClockifyVerifiedComponentRequest()` reads `auth_token`, verifies the token, and passes the
  verified claims to the handler.
- `withClockifyVerifiedLifecycleRequest()` reads `X-Addon-Lifecycle-Token`, verifies the token, and
  passes the verified claims to the handler.
- `withClockifyInstalledLifecycleRequest()` also requires the installed lifecycle body shape and
  matches the payload `workspaceId`/`addonId` to the verified claims before the handler runs.
- `withClockifyVerifiedWebhookRequest()` requires `expectedEventType`; it can also call
  `getExpectedWebhookAuthToken({ workspaceId, addonId, eventType })` after the first JWT pass and
  event plus nonblank installation-context checks, then verify the resolved stored token before
  invoking the handler. Invalid or contextless requests do not reach the lookup.
  Configure exactly one token source for every route: either a fixed `expectedWebhookAuthToken` or
  the lookup callback, never neither or both.

For component and lifecycle routes, use the narrower helpers when you only need to verify the
signed add-on JWT:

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

These request helpers expect an `AddonRequest` whose `query` is a `URLSearchParams` — the shape the
SDK's Node, Express, and Fetch adapters produce. If you already hold the raw token string (for
example, an Express route reading `req.query.auth_token` or `req.headers['x-addon-lifecycle-token']`
itself), call `verifyClockifyToken(parser, token, options)` directly; it returns the same typed
result without an `AddonRequest`.

Lifecycle body helpers are intentionally small runtime guards. They verify the documented payload
shape and let you bind a lifecycle body to already verified `workspaceId` and `addonId` claims before
persisting installation data or webhook `authToken` values. After
`clockifyLifecyclePayloadMatchesClaims()` returns true, TypeScript treats the claims as carrying
required `workspaceId` and `addonId` strings.

## Wire → header → helper

`verifyClockify*Request()` reads naturally as "verify this signed request", which fits the general
and webhook cases but reads awkwardly for the component/lifecycle cases, which are really "check
this bearer token". The SDK also exports `@deprecated` naming aliases with the "verify ... token"
shape for those — purely additive, never a replacement for the canonical export, and no call site in
this package switches to them:

| Wire credential                       | Header/query                               | Canonical helper                   | `@deprecated` alias    |
| ------------------------------------- | ------------------------------------------ | ---------------------------------- | ---------------------- |
| Component user token                  | `auth_token` query param                   | `verifyClockifyComponentRequest()` | `verifyComponentToken` |
| Lifecycle token (no `exp` by default) | `x-addon-lifecycle-token` header           | `verifyClockifyLifecycleRequest()` | `verifyLifecycleToken` |
| Webhook signature + stored token      | `clockify-signature` header + stored token | `verifyClockifyWebhookRequest()`   | `verifyWebhookToken`   |

Each alias is a direct reference to its canonical function (`export const verifyComponentToken =
verifyClockifyComponentRequest`), so both names share one implementation and one set of test
coverage — calling the alias is identical to calling the canonical export.

## Environments and Regions

Clockify can issue tokens for different environments and regions. Do not hardcode API, reports,
locations, or screenshots hosts. Read those URLs from the verified token claims, or use
`getClockifyEnvironmentContext(claims)` to collect them in one object. Missing claims stay
`undefined`; the SDK does not provide fallback production URLs.

`apiUrl` comes from the verified `INSTALLED` payload and is stored in
`ClockifyInstallationContext`; `backendUrl` is a signed JWT claim. Use
`resolveClockifyApiBaseUrl({ apiUrl, backendUrl })` to produce the versioned `/v1` entity REST base.
The first valid `apiUrl` wins. If `apiUrl` is missing or invalid, the resolver tries `backendUrl`.
Trailing path slashes are trimmed, and `/v1` is appended only when missing. The resolvers accept
absolute HTTPS URLs, plus HTTP only for
canonical `localhost`, `127.0.0.1`, and `[::1]` loopback hosts. They return `undefined`
for malformed or relative values, credentials, query strings, fragments, unsupported schemes, and
non-loopback HTTP when no valid candidate remains. Use
`resolveClockifyReportsBaseUrl({ reportsUrl })` for the reports claim; do not derive reports hosts
from the API host.

Marketplace paths under `/addon/...` use a different base contract.
`ClockifyAddonClient` requires that verified `backendUrl`; `apiUrl` is not an interchangeable
Marketplace endpoint base. Retain the verified `backendUrl` separately from `apiUrl` in the same installation record and persist both in one write.
`getClockifyEnvironmentContext()` also surfaces the `ptoUrl` claim alongside the hosts listed above
when Clockify includes it.
