# Product Surface: @apet97/clockify-addon-sdk

The shipped package boundary. Use it to decide whether a feature belongs in this repository, in an application or in an entity-specific Clockify client.

The package is a layered TypeScript toolkit for CAKE.com Marketplace add-ons for Clockify. The SDK and the `create-clockify-addon` creator are published to the npm registry.

## Included

- **Schemas.** Manifest schemas 1.2, 1.3, 1.4, 1.5, 1.5.1 and 1.6, with vendored provenance. Raw SHA-256 checks run before generated-code drift checks. 1.5.1 adds `TIME_OFF_REQUEST_STARTED` (`ClockifyManifest.v1_5_1Builder()`, `generated.v1_5_1`). The UI-blocks component starts at 1.6.
- **Builders** generated from the schemas, with runtime guards for required array setters that default to `[]` for Java parity. Typed setting helpers pair the setting type with its value.
- **Validation.** Generated static draft-04 validators for 1.2-1.6. They load no AJV compiler and use no string code generation, so the API works in Node and Workers.
- **Routing** of `GET /manifest`, path validation, `404`, `405`, `HEAD`, `OPTIONS`, quiet handled `500` and single-use middleware `next()`.
- **Registration** of lifecycle, component, settings and webhook descriptors. An optional descriptor array is created only after its route binds. Identical predeclared descriptors are reused, and a same-path conflict leaves router and manifest unchanged.
- **Verification.** RS256 JWT verification (`jose`), request helpers and handler wrappers for component, lifecycle, installed-lifecycle and webhook routes, and lifecycle payload guards.
- **Adapters** for Node `http`, Express and Fetch. Node and Fetch enforce a default 1 MiB body limit before dispatch on every method, for declared and streamed bodies. A malformed declared length gets `400` without application error reporting. Node and the Express structural fallback keep repeated leading slashes as path data. Express is an optional peer, and the host owns its body limits.
- **Error reporting.** Optional `onError(error, context)` for router and adapter errors. The context has no raw bytes or native host requests, and known Clockify credentials are redacted.
- **Browser responses.** Hardened HTML and JSON, CSP directives that callers cannot override, fail-closed public-origin resolution and a UI bridge.
- **Storage.** Encrypted installation-store contracts, generation deletion when the caller supplies the generation, and webhook idempotency leases. A delete without a generation is unconditional, because the `DELETED` payload has none.
- **`ClockifyAddonClient`:** token exchange, structured settings, encoded path and query values, bounded retries, caller aborts and fail-closed redirects.
- **Creator**, a separate ESM-only workspace with a typed programmatic export. Its packed artifact generates Node and Worker, minimal and all, projects that install the packed SDK, type-check, run, serve schema-valid manifests with exact route counts, exercise Worker routes in real `workerd` and compile Worker entry points in Wrangler dry-runs.
- The [spec compiler](../../create-clockify-addon/README.md#generate-from-a-spec) validates a closed JSON document, derives scopes from handler operations and builds a `defineAddon` project. It keeps local handler files and supports the five Node or Worker storage combinations, with signed offline tests on the Clockify testkit.
- Package documentation and the vendored schemas.

## Excluded

- Entity REST resources and full Clockify entity clients. The SDK calls only the add-on token and settings endpoints and offers a generic authenticated transport.
- Database-specific drivers and hosted infrastructure.
- Marketplace submission and developer-portal automation.
- Pumble and Plaky add-ons.
