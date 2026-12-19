<div align="center">

# Clockify Add-on SDK for TypeScript

A server-side SDK and executable Node/Worker scaffold for Clockify manifests, lifecycle events,
components, webhooks, and Marketplace-specific API calls.

<p>
  <a href="https://www.npmjs.com/package/@apet97/clockify-addon-sdk"><img alt="SDK npm version" src="https://img.shields.io/npm/v/%40apet97%2Fclockify-addon-sdk?label=SDK"></a>
  <a href="https://www.npmjs.com/package/create-clockify-addon"><img alt="Creator npm version" src="https://img.shields.io/npm/v/create-clockify-addon?label=creator"></a>
  <a href="https://github.com/apet97/addon-ts-sdk/actions/workflows/ci.yml"><img alt="SDK CI" src="https://github.com/apet97/addon-ts-sdk/actions/workflows/ci.yml/badge.svg?branch=main"></a>
  <a href="https://www.npmjs.com/package/@apet97/clockify-addon-sdk"><img alt="Node.js support" src="https://img.shields.io/node/v/%40apet97%2Fclockify-addon-sdk"></a>
  <a href="./LICENSE"><img alt="MIT license" src="https://img.shields.io/github/license/apet97/addon-ts-sdk"></a>
</p>

</div>

> Independent, unofficial project. Not affiliated with, endorsed by, or supported by Clockify or
> CAKE.com.

## Build your first add-on

1. `npm create clockify-addon@latest my-addon -- --key team-time`, with the key of your add-on in the Developer Portal in place of `team-time`.
2. Supply the public and iframe parent origins through the environment or a local `.env` file.
3. Run the generated project and open `GET /manifest`.
4. Add the manifest URL in the Clockify developer workspace.

[Full getting-started guide](docs/getting-started.md)

## How a Clockify add-on works

`manifest -> INSTALLED -> component/webhook -> Clockify API -> DELETED`

[Lifecycle and responsibility model](docs/how-an-addon-works.md)

## What the SDK owns

This repository handles the **inbound add-on boundary**: manifests, signed component and lifecycle
requests, webhooks, settings, iframe integration, and runtime wiring. It is not a general-purpose
Clockify REST API client.

```text
Clockify request
  -> @apet97/clockify-addon-sdk verifies and routes it
  -> your add-on application persists credentials and runs business logic
```

| Capability             | SDK support                                                                                 |
| ---------------------- | ------------------------------------------------------------------------------------------- |
| Typed manifests        | Six schemas from 1.2 through 1.6, including 1.5.1, with builders and runtime validation     |
| Verified requests      | RS256 component, lifecycle, and stored-token webhook verification with context checks       |
| Runtime adapters       | Node.js `http`, optional Express integration, and the standard Fetch API                    |
| Add-on services        | Claim-driven token exchange, settings, and encoded path/query requests with bounded retries |
| Installation workflows | Store contracts, encryption wrappers, lifecycle guards, and webhook idempotency leases      |
| Browser integration    | Hardened HTML/JSON responses and an exact-origin iframe bridge                              |

Entity-specific Clockify REST APIs remain outside this package. See
[Product Surface](docs/maintainers/product-surface.md) for the exact boundary.

## Packages and runtimes

| Package                                                                                  | Purpose                                                                                          | Distribution                  |
| ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ----------------------------- |
| [`@apet97/clockify-addon-sdk`](https://www.npmjs.com/package/@apet97/clockify-addon-sdk) | Manifests, routing, verification, adapters, storage contracts, client helpers, and UI primitives | ESM + CommonJS, Node 22.13.0+ |
| [`create-clockify-addon`](https://www.npmjs.com/package/create-clockify-addon)           | CLI and typed programmatic scaffolding for Node or Worker projects                               | ESM, Node 22.13.0+            |

The SDK root stays runtime-neutral. Host integrations are explicit:

| Runtime         | Import                                        |
| --------------- | --------------------------------------------- |
| Node.js HTTP    | `@apet97/clockify-addon-sdk/adapters/node`    |
| Express         | `@apet97/clockify-addon-sdk/adapters/express` |
| Fetch / Workers | `@apet97/clockify-addon-sdk/adapters/fetch`   |

For an existing project, install the SDK directly:

```bash quick-start=install
npm install @apet97/clockify-addon-sdk
```

## Documentation

- [Documentation index](docs/README.md)
- [Getting started](docs/getting-started.md)
- [How an add-on works](docs/how-an-addon-works.md)
- [SDK package guide](addon-sdk/README.md)
- [Creator CLI and programmatic API](create-clockify-addon/README.md)
- [Generate a typed project from an add-on spec](create-clockify-addon/README.md#generate-from-a-spec)
- [API reference](addon-sdk/docs/api-reference.md)
- [Changelog](CHANGELOG.md)

## Examples

[`examples/required-fields-audit`](examples/required-fields-audit/addon.spec.json) and its PostgreSQL twin
[`examples/required-fields-audit-pg`](examples/required-fields-audit-pg/addon.spec.json) are complete add-ons that
`create-clockify-addon` built from `addon.spec.json`: a sidebar component, a settings page, webhooks,
a backfill job and an SVG icon. [`examples/e2e`](examples/e2e/src/harness.ts) runs both against the Clockify
emulator. [`examples/retainer-pace`](examples/retainer-pace/README.md) keeps the hours of each client or
project retainer from time-entry webhooks, shows the pace in a sidebar and a Projects tab, and corrects the totals
from the detailed report every hour. [`examples/client-approval`](examples/client-approval/README.md) gives a person
at a client a one-time link to approve or reject a submitted timesheet, and keeps the decision and an audit trail
for the managers. [`examples/approval-payroll`](examples/approval-payroll/README.md) takes each week through approval by a
manager and confirmation by a different payroll officer, reopens or flags it when approved time changes, and exports
it once to a payroll system, also across lost answers and restarts. [`examples/budget-alerts`](examples/budget-alerts/README.md) reads the time and money
estimates of projects, raises one alert each time use crosses a threshold in a budget period, posts it once, signed,
to a configured webhook URL, and lists it in a sidebar where admins acknowledge it.
[`examples/workspace-doctor`](examples/workspace-doctor/README.md) explains wrong amounts, missing entries, rounding
and time-zone surprises from the records it reads, and never writes.
[`examples/data-feeds`](examples/data-feeds/README.md) lets an admin define a data set and pull it as JSON or CSV from
a revocable URL that serves only while that admin keeps access, with money per currency and unknown values kept
unknown. `npm run verify:examples` checks
them against their specs and runs their tests;
`npm run bench` measures the SDK hot paths.

## Verification and trust

From the repository root, run `npm run proofs` to list the checks and their purpose.
Run `npm run proofs:check` to confirm that the listed commands exist. Run each named
command to check the corresponding behaviour.

The repository verifies what users install, not only workspace source:

- Package linting checks both packed artifacts with publint and Are The Types Wrong.
- Installed ESM, CommonJS, and TypeScript consumers import the packed SDK.
- All four Node/Worker and minimal/all-feature projects are generated and executed from tarballs.
- Generated manifests are validated, and failure paths are exercised.
- Vendored schemas and public API declarations are checked for drift.
- Bounded [formal checks](docs/maintainers/quality-gates.md#independent-checks) exercise storage,
  leases, client retries, webhook authentication, registration, the bridge, jobs, and definitions.
  Pinned TLC checks both webhook and job models.

Prepare the [integration dependencies and test database](docs/maintainers/quality-gates.md)
for the canonical gate.

```bash
npm ci
npm run ci:verify
```

For a future version, maintainers run `npm run release:verify` before publication and
`npm run verify:registry` afterward.

See [Quality Gates](docs/maintainers/quality-gates.md),
[Release Evidence](docs/maintainers/release-readiness.md), and
[Marketplace Coverage](docs/maintainers/marketplace-coverage.md) for the proof boundaries.

## Contributing

Source development requires Node 22.13.0 or newer. Start with:

```bash
npm ci
npm run verify:fast
```

Read [CONTRIBUTING.md](CONTRIBUTING.md) before changing generated models or public API, and use
[SECURITY.md](SECURITY.md) for private vulnerability reporting.

## License and project status

MIT licensed. Clockify and CAKE.com are trademarks of their respective owners.
