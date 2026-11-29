# Parity Checklist

This maintainer checklist records verified Java-parity requirements and intentional TypeScript
extensions. It is evidence for contributors, not an end-user feature guide.

This document tracks Java parity requirements and the reviewed TypeScript adaptations.

## Source Baseline

- [x] Official Java SDK source checked against `clockify/addon-java-sdk` main commit `1b3a60d17a12adf28ae37ede687558fd50e0a33c`
- [x] Local `addon-java-sdk-main/` snapshot corresponds to that earlier baseline.
- [x] Java SDK 1.5.8 comparison at `906d596f62398d14e65b792359f01fed6bb02c7e` supplies the exact 1.5.1 manifest resource.
- [x] Java schema resources 1.2, 1.3, and 1.4 are byte-identical to the TS vendored schemas
- [x] TS schemas 1.5 and 1.6 match the live Clockify manifest schema endpoint structurally

## Core Shared Engine

- [x] Auto-register GET `/manifest` in `Addon` constructor
- [x] Reject registered paths ending in slash or without leading slash (matches `ValidationUtils.isValidManifestPath`)
- [x] Return 404 Not Found for an unknown path
- [x] Return 405 Method Not Allowed with `Allow` when the exact path exists for another method
- [x] Internal Server Error (500) on exceptions inside handlers
- [x] Trim trailing slash on incoming requests during dispatch
- [x] Prevent duplicate route registration by throwing an error
- [x] Run filter/middleware chain before executing handler

## Clockify Layer

- [x] Webhook registration registers POST route and pushes to `manifest.webhooks`
- [x] Lifecycle event registration registers POST route and pushes to `manifest.lifecycle`
- [x] Component registration registers GET route and pushes to `manifest.components`
- [x] Custom settings route registration registers GET route and sets `manifest.settings` to path
- [x] Duplicate registration failure leaves manifest unmutated
- [x] JWT verification matches RSA signature parser (with claims issuer=clockify, type=addon, sub=addonKey)
- [x] JWT verification pins the accepted signing algorithm to RS256, matching Marketplace token guidance
- [x] Request helpers expose documented auth wire names (`clockify-signature`, `clockify-webhook-event-type`, `X-Addon-Lifecycle-Token`, `X-Addon-Token`, `auth_token`)
- [x] Webhook verification can reject missing/mismatched event headers and workspace/add-on claim mismatches
- [x] Lifecycle verification can use `X-Addon-Lifecycle-Token` with the same signature and claim checks
- [x] Environment/region URL handling is claim-driven, with no hardcoded fallback hosts

## TS Extensions / Adaptations

- [x] Support schema versions 1.5, 1.5.1, and 1.6 in addition to 1.2, 1.3, and 1.4
- [x] Type-safe step builders for required vs optional fields
- [x] Express middleware adapter
- [x] Fetch API request/response adapter (Hono/Cloudflare compatibility)
- [x] Node HTTP createServer adapter
- [x] `wrapClockifyInstallationStoreWithEncryption()` — encrypted-at-rest installation/webhook
      credential persistence with key-rotation support, not present in the Java SDK
- [x] `runClockifyIdempotentWebhook()` / `ClockifyIdempotencyLeaseStore` — webhook redelivery
      dedup with an ownership-checked lease, not present in the Java SDK
- [x] `ClockifyAddonClient` — a typed Marketplace `/addon/...` HTTP client with retry/backoff
- [x] Public-key fingerprint pinning (`CLOCKIFY_PLATFORM_PUBLIC_KEY_SHA256`) for rotation seams

## Documented Behavioral Divergences From Java

Each row: what Java does, what TS does, and why the TS behavior is deliberate rather than drift.

| Area                              | Java                                                                                                                                                                                                                                                                                               | TS                                                                                                                                   | Why TS is deliberate                                                                                                                                                                                                                                             |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unknown path                      | `Addon.java` returns 405 for any unregistered path                                                                                                                                                                                                                                                 | `shared/addon.ts` returns 404 when no method is registered for the path at all, 405 only when the path exists for a different method | 404 is the RFC 9110-correct response for a genuinely unknown resource; a port from Java must check for 404, not assume 405, on an unknown path                                                                                                                   |
| Empty request path                | Java's trailing-slash trim throws on an empty string (`StringIndexOutOfBoundsException`)                                                                                                                                                                                                           | `trimTrailingSlash("")` guards `path.length > 0` first and returns `""` without throwing                                             | Fixes a latent Java crash on an empty URI; TS is strictly safer, not merely different                                                                                                                                                                            |
| Webhook token check order         | Not specified by the platform; left to the application                                                                                                                                                                                                                                             | `verifyClockifyWebhookRequest` verifies the JWT before comparing the stored token (see the P0 security fixes above)                  | Closes a token-probing oracle a naive Java-parity port would reproduce                                                                                                                                                                                           |
| Middleware `next()` called twice  | Silently allowed                                                                                                                                                                                                                                                                                   | Throws `"Middleware next() called multiple times."`                                                                                  | Hardens over a Java gap: a double-next in Java corrupts response state without an error to point at                                                                                                                                                              |
| `component.settings` field setter | `DefinitionProcessor.java`'s generic model setter hardcodes its parameter name as `settings` while its generated body statement references the field's own name — reading the annotation processor source, this shape would not compile for a field literally named anything other than `settings` | `clockify-addon.ts`'s `registerCustomSettings` assigns `m.settings = path` directly, unconditionally correct for any field           | Not independently reproduced by compiling the Java generator; documented from reading the generator source, not asserted as a confirmed runtime failure                                                                                                          |
| `DELETED` lifecycle guard         | Not specified; left to the application                                                                                                                                                                                                                                                             | `InMemoryClockifyInstallationStore.delete()` is unconditional unless the caller supplies `installedAt`                               | The `DELETED` payload carries no installation generation; an application that wants to guard against a stale delete must retain its own `installedAt` and pass it explicitly (see the installation-and-storage guide)                                            |
| `AddonResponse` JSON boundary     | Java returns typed responses.                                                                                                                                                                                                                                                                      | `isJsonBody()` accepts plain objects, null-prototype objects, arrays, and `Date`.                                                    | All three adapters reject unsupported top-level class instances during body serialization.                                                                                                                                                                       |
| `UNINSTALLED` event               | Not a Marketplace lifecycle term                                                                                                                                                                                                                                                                   | Not implemented; `DELETED` is the documented deletion event                                                                          | No migration needed — `UNINSTALLED` was never part of either SDK's supported surface                                                                                                                                                                             |
| Lifecycle token expiration        | Not specified by the platform                                                                                                                                                                                                                                                                      | `verifyClockifyLifecycleRequest` defaults `requireExpiration` to `false`; `verifyClockifyComponentRequest` keeps it `true`           | This policy applies to the signed header JWT. An expired supplied claim fails verification. The payload credential is stored separately.                                                                                                                         |
| `scopes` requiredness             | Schema 1.2's manifest requires `scopes`                                                                                                                                                                                                                                                            | Schema 1.3+ makes `scopes` optional                                                                                                  | Vendored schema fact, not a TS behavior choice — verified directly against `schemas/clockify-manifests/1.2.json` (`required` includes `scopes`) vs 1.5 (it does not). A manifest ported from 1.2 to a later version may drop `scopes` without a validation error |
| `component.label` requiredness    | Schema 1.2's component does not require `label`                                                                                                                                                                                                                                                    | Schema 1.4+ requires `label`                                                                                                         | Vendored schema fact — verified directly against `schemas/clockify-manifests/1.2.json` vs `1.4.json`'s component `required` array. A 1.2 manifest that omits `label` fails validation once ported to 1.4+                                                        |

## Manifest schema coverage

The generated namespaces are `v1_2`, `v1_3`, `v1_4`, `v1_5`, `v1_5_1`, and `v1_6`.

- [x] v1.5 webhook builders expose latest events such as `TIME_ENTRY_SPLIT`
- [x] v1.5 lifecycle builders expose `STATUS_CHANGED`
- [x] v1.5 component builders expose `invoices.action`
- [x] v1.5 manifest settings accept both self-hosted settings paths and structured settings objects
- [x] Compile-time probes cover 1.5-only differences so schema drift fails `npm run type-check`
- [x] `ClockifyManifest.v1_5_1Builder()` emits literal 1.5.1. `generated.v1_5_1` and 1.6 expose `TIME_OFF_REQUEST_STARTED`
- [x] v1.6 component builders expose `timeentries.action.uiblocks`
- [x] Runtime validation and generated-drift checks cover schemas 1.2-1.6
