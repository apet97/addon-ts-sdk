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

## Package reference

- [SDK README](../addon-sdk/README.md): installation, imports, adapters, testing and schemas.
- [API reference](../addon-sdk/docs/api-reference.md): entry points and exported contracts.
- [Creator README](../create-clockify-addon/README.md): commands, options, layout and configuration.

Each generated project has its own `AGENTS.md` and `llms.txt`.

## Development and security

- [Development](../README.md#development): setup from a clone and the check commands.
- [Repository rules](../AGENTS.md): hard limits, generated files, document ownership, commits and publication.
- [Security policy](../SECURITY.md): private reports and supported releases.

## Maintainers

- [Maintainer documentation](maintainers/README.md)

## Upstream, generated and historical material

- [`MARKETPLACE_DOCS/`](../MARKETPLACE_DOCS/README.md) is the upstream Marketplace snapshot with its provenance. It is not builder documentation.
- `addon-sdk/public-api.snapshot.md` is generated evidence of the API surface. Do not edit it by hand.
- Git ignores local notes such as `GOAL.md` and `verification_report.md`. They are not documentation. The repository keeps no historical session plans or design records.

Run `npm run verify:docs` after you change authored Markdown. It skips upstream snapshots, generated evidence, historical material and ignored notes.
