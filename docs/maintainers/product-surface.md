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
- **Storage.** Encrypted installation-store contracts, generation deletion when the caller supplies the generation, and webhook idempotency leases. A delete without a generation is unconditional, because the `DELETED` payload has none. `/stores/sqlite`, `/stores/postgres` and `/stores/d1` keep them in SQLite, PostgreSQL or Cloudflare D1, with versioned migrations.
- **`ClockifyAddonClient`:** token exchange, structured settings, encoded path and query values, bounded retries, caller aborts and fail-closed redirects.
- **Definitions.** `defineAddon` declares routes, settings, storage and jobs. `ctx.clockify` in a handler is the Clockify SDK (`@apet97/clockify115-sdk`, an optional peer), limited to the operations that the handler lists in `uses`.
- **Projections.** A [local copy of the time entries](projections.md) that the SDK keeps correct from webhooks and a reconcile job.
- **Deliveries.** `ctx.deliver` keeps a message for an outside service [until it is delivered or refused](../guides/production-kit.md#messages-that-must-arrive).
- **Secrets.** `ctx.secrets` stores the [secrets of an installation](../guides/production-kit.md#secrets-of-an-installation) encrypted. Uninstall deletes them.
- **Jobs.** [Durable jobs](../guides/production-kit.md#durable-jobs-with-progress) on SQL storage, with schedules, leases, row receipts and progress. A job that a crash stopped resumes after a restart.
- **Creator**, a separate ESM-only workspace with a typed programmatic export. Its packed artifact generates Node and Worker projects, minimal and all. They install the packed SDK, type-check, run and serve schema-valid manifests with exact route counts. Worker routes run in real `workerd`, and Worker entry points compile in Wrangler dry-runs.
- The [spec compiler](../../create-clockify-addon/README.md#generate-from-a-spec) validates a closed JSON document, derives scopes from handler operations and builds a `defineAddon` project. It keeps local handler files and supports the five Node or Worker storage combinations, with signed offline tests on the Clockify testkit.
- Package documentation and the vendored schemas.

## Excluded

- An entity client of its own. Entity resources, the CLI and MCP belong to `clockify-ts-sdk`, and `ctx.clockify` calls that SDK. `ClockifyAddonClient` calls only the add-on token and settings endpoints and offers a generic authenticated transport.
- The database and the hosting. SQLite comes with Node. For PostgreSQL the application installs `pg` and runs the server, and on Cloudflare it binds its own D1 database. The package runs no service.
- Marketplace submission and developer-portal automation.
- Pumble and Plaky add-ons.
