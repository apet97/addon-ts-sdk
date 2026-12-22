# Documentation

## Start here

- [Quick start: request to installed add-on](quick-start.md)
- [Getting started](getting-started.md)
- [How an add-on works](how-an-addon-works.md)

## Builder task guides

- [Manifest and registration](guides/manifest-and-registration.md)
- [Installation and storage](guides/installation-and-storage.md)
- [Components and UI](guides/components-and-ui.md)
- [Webhooks and idempotency](guides/webhooks-and-idempotency.md)
- [Calling Clockify](guides/calling-clockify.md)
- [Deployment and operations](guides/deployment-and-operations.md)
- [Production kit](guides/production-kit.md)
- [Local Clockify host](guides/local-host.md)
- [From a request to a verified add-on](guides/request-to-addon.md)
- [Troubleshooting](guides/troubleshooting.md)
- [Migrating to 2.0](migration-2.0.md)

## Package entry points

- [SDK package README](../addon-sdk/README.md): installation, imports, runtime adapters, testing, schemas and reference links.
- [Creator package README](../create-clockify-addon/README.md): CLI options, the four scaffold variants, generated layout, configuration and first-run commands.
- [API reference](../addon-sdk/docs/api-reference.md): public entry points and exported contracts.

Each generated project has its own README with its local commands, configuration, request flow and production storage checklist.

## Development and security

- [Development](../README.md#development): setup from a clone and the commands that run the checks.
- [Repository rules](../AGENTS.md): hard limits, generated-file boundaries, documentation ownership, commit scope and publication limits.
- [Security policy](../SECURITY.md): private reporting, supported releases, application-owned controls and security guidance.

## Maintainers

- [Maintainer documentation](maintainers/README.md): architecture, product boundaries, quality gates, release and Marketplace evidence, migration history and Java parity.

## Upstream, generated and historical material

- [`MARKETPLACE_DOCS/`](../MARKETPLACE_DOCS/README.md) is the preserved upstream Marketplace snapshot and its provenance. It is not builder documentation.
- `addon-sdk/public-api.snapshot.md` is generated API-surface evidence that the repository gates check. Do not edit it by hand.
- Ignored local notes, such as `GOAL.md` and `verification_report.md`, are not tracked and not documentation. Past session plans and design records are not kept in the repository.

Run `npm run verify:docs` after you change authored Markdown. It checks local links and anchors, builder navigation, documentation ownership and configured stale claims. It skips upstream snapshots, generated evidence, historical material and ignored local notes.
