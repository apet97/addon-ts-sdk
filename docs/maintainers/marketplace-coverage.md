# Marketplace Coverage Matrix

This matrix maps the vendored `MARKETPLACE_DOCS` snapshot to SDK behavior and recorded proof. It is not a claim of fresh Marketplace acceptance. "Application responsibility" means that no SDK success response stands for the work.

| Marketplace area         | SDK coverage                                                                                                                                                              | Proof                                                                             |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Introduction             | Manifest, runtime, lifecycle, webhook, component, client and UI layers                                                                                                    | API reference and packed projects                                                 |
| Quick start              | Packed projects of each shape, runtime and store: valid manifests, 401 for unsigned pages, no service without the public origin, and the Worker bundles in real `workerd` | executable `verify:scaffolds` and `verify:quick-start`                            |
| Lifecycle                | Typed payload guards, verified wrappers, encrypted storage, and caller-qualified generation deletes                                                                       | lifecycle, creator and installation-store suites                                  |
| UI components            | Generated component builders and hardened HTML responses                                                                                                                  | builder, security and creator suites                                              |
| Webhooks                 | Fixed-token raw verification, exactly-one-source wrappers, signed installation context, 1 MiB limits and owner leases                                                     | request-verification and webhook-idempotency suites                               |
| Structured settings      | Typed builders plus claim-driven GET/PATCH clients with bounded timeouts, bounded retry fallback, and response cleanup                                                    | settings and add-on-client suites                                                 |
| Developer account        | Application responsibility; authenticated installation remains outside deterministic repo gates                                                                           | [authenticated evidence](release-readiness.md)                                    |
| Authentication           | RS256, issuer/type/subject pinning, expiry profiles and context matching                                                                                                  | request-verification suite                                                        |
| Environments and regions | Absolute HTTPS/canonical loopback URLs, exact direct-client loopback spellings, encoded nondegenerate segments, and fail-closed origins                                   | request-wire, client and origin suites                                            |
| Window events            | Source/origin-checked subscriptions and typed actions. Pages with UI blocks [do not renew their token](../guides/components-and-ui.md#pages-with-ui-blocks)               | UI suite                                                                          |
| Development checklist    | Security responses, redaction boundary, package, generated project and audit gates                                                                                        | `ci:verify`                                                                       |
| Publishing and privacy   | Security and release checklists; no automatic Marketplace submission                                                                                                      | release-readiness and SECURITY                                                    |
| Private add-ons          | Same manifest/runtime contract. The visibility and the allowed workspaces are set in the developer portal                                                                 | none here: [vendored page](../../MARKETPLACE_DOCS/13-private-addon-deployment.md) |
| Manifest                 | Builders and static validators from the vendored schemas 1.2 to 1.6, typed settings, and scopes derived from the declared operations                                      | builder, manifest-validation, schema-provenance and scopes suites                 |

Each vendored document keeps its source URL and capture marker. Network checks of schema and documentation freshness run outside the root CI gate.

Clockify's real `DELETED` payload has `addonId`, `workspaceId` and `asUser`, but no installation generation. `ClockifyInstallationStore.delete()` rejects a stale generation only when the caller supplies `installedAt`. Without it, the delete is unconditional. A generated project does that, so it does not claim protection from late events of an earlier installation.

## Evidence boundaries

The [release record](release-readiness.md) owns exact published versions, registry hashes,
CI receipts, and the release-by-release scope of authenticated checks. The most recent
authenticated developer-workspace pass of a release, that of 1.2.0, covered installation, deletion,
the signed component, and five of seven registered time-entry webhooks. `TIME_ENTRY_SPLIT` and
`TIME_ENTRY_RESTORED` were not in it, because only Clockify's page can raise them. They were recorded
later, on 2026-12-22, from the webhooks of a developer workspace and without an add-on
(clockify-ts-sdk `spec/evidence/webhook-log/page.json`). The
[table of events](../guides/webhooks-and-idempotency.md#which-events-to-receive) follows that recording.

## Sanitized developer-workspace route receipt (2026-07-14)

The creator tarball generated a disposable Node all-features project, and the project installed the
SDK tarball from the same clean release source, `303f9c6a732707b572f418b592e75575811a7447`. The packed SDK validated its schema 1.5 manifest
with exactly one component, two lifecycle hooks, and one webhook. Before installation, runtime
preflight confirmed an unknown route returned 404, an unsigned component request returned 401, and
production configuration failed closed without an explicit public origin.

The authenticated Firefox developer workspace accepted the manifest. The signed component rendered
its expected HTML with CSP present and no `X-Frame-Options` response header. The redacting request
counter retained only this successful sequence:

```text
GET  /manifest             200
POST /lifecycle/installed  204
GET  /component            200
POST /webhooks/time-entry  204
POST /webhooks/time-entry  204
POST /lifecycle/deleted    204
```

The two webhook deliveries covered the disposable entry's create/stop updates. The entry was
deleted, the add-on was uninstalled, and the server, tunnel, proxy, generated project, screenshots,
packed files, and temporary workspace were removed. The component header check retained booleans
only. No headers, query strings, request bodies, JWTs, tokens, or tunnel hostname were retained.

## Final-SHA sanitized live receipt (2026-07-12)

This receipt applies to final runtime commit `e74e1f7c1b307791b485f0a25b10a0df0fe7e725` after the
request-target, registration, Worker-start, and packed-creator remediations. It proves that exact
runtime SHA; it is not evidence of a Marketplace submission or of future code changes.

Before the disposable pass, the hosted Mileage reference returned an `UP` health response, exposed
a schema 1.5 manifest, and rendered its installed iframe in the authenticated Firefox workspace.
Its already-dirty checkout was not modified.

A packed Node all-features scaffold then produced a schema-valid manifest with exactly one
component, two lifecycle hooks, and one webhook. The developer workspace accepted the manifest and
the redacting request counter recorded only this successful sequence:

```text
GET  /manifest             200
POST /lifecycle/installed  204
GET  /component            200
POST /webhooks/time-entry  204
POST /lifecycle/deleted    204
```

The first iframe attempt was correctly refused when `frame-ancestors` named the production Clockify
origin. Setting `CLOCKIFY_PARENT_ORIGIN` to the exact developer-workspace origin allowed the signed
component to render. The disposable two-hour entry was deleted, the add-on was uninstalled, and the
temporary server, tunnel, proxy, and files were removed. No headers, query strings, request bodies,
JWTs, tokens, or tunnel hostname were retained.
