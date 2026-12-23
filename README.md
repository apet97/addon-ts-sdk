<div align="center">

# Clockify Add-on SDK for TypeScript

A server-side SDK for Clockify manifests, lifecycle events, components, webhooks and Marketplace
API calls, and a generator for Node and Worker projects.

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

Version 2 of the creator and the Clockify packages it uses are not on npm yet (npm still has
1.3.1), so build them from source with Git and Make.

You need Node 24.15 or later to build an add-on: this repository, the creator and every generated project use it. The published packages also run in an application on Node 22.13 or later.

```sh
git clone https://github.com/apet97/addon-ts-sdk
cd addon-ts-sdk
npm ci
npm run local:setup   # fetch, build and link the pinned Clockify SDK (a minute or more the first time)
npm run build
npm run local:new -- ../my-addon --request "Tag time entries that have no project"
```

`local:setup` fetches the `clockify-ts-sdk` commit that `.clockify-ts-sdk-ref` names into `.sdk/`,
builds its SDK and testkit there and links them into `node_modules`. A second run changes nothing.
Run it again after each `npm ci`, because `npm ci` removes the links. To work on both repositories
at once, clone `clockify-ts-sdk` next to this checkout, or set `CLOCKIFY_TS_SDK_DIR` to its path:
`local:setup` then links that checkout and fetches nothing.

`local:new` writes a starter spec and invariants in `../my-addon` and links its `node_modules` to
this checkout, so never run `npm install` there. Continue with the [quick start](docs/quick-start.md):
fill in the spec, then run each step as `npx create-clockify-addon . --workflow <step>` inside
`../my-addon`. To start from a working add-on, see [Getting started](docs/getting-started.md).

## How a Clockify add-on works

`manifest -> INSTALLED -> component/webhook -> Clockify API -> DELETED`

[Lifecycle and responsibility model](docs/how-an-addon-works.md)

## What the SDK owns

The SDK owns the inbound add-on boundary: manifests, signed component and lifecycle requests, webhooks, settings, iframe integration and runtime wiring. It is not a general Clockify REST client.

```text
Clockify request
  -> @apet97/clockify-addon-sdk verifies and routes it
  -> your add-on application persists credentials and runs business logic
```

| Capability             | SDK support                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Typed manifests        | Six schemas from 1.2 through 1.6, 1.5.1 included, with builders and runtime validation                                                                                                                                                                                                                                                                                                                                                                                           |
| Verified requests      | RS256 component, lifecycle and stored-token webhook verification with context checks                                                                                                                                                                                                                                                                                                                                                                                             |
| Runtime adapters       | Node.js `http`, optional Express, the standard Fetch API                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Add-on services        | Claim-driven token exchange, settings, encoded path and query requests with bounded retries                                                                                                                                                                                                                                                                                                                                                                                      |
| Installation workflows | Store contracts, encryption wrappers, lifecycle guards, webhook idempotency leases                                                                                                                                                                                                                                                                                                                                                                                               |
| Browser integration    | Hardened HTML and JSON responses, an exact-origin iframe bridge                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Rate limits            | `writeOnce` and `ClockifyAddonClient` resend a write only after Clockify's own 429 refusal, which applies nothing: after `Retry-After` or 1 s doubling to 10 s with jitter, up to 10 times, with the job's lease checked before each resend. A start or stop of a timer and the delete of an invoice line do not name their record, so `ClockifyAddonClient` sends them once, and `writeOnce` again only with a `read`. Other 429s, timeouts and 5xx are read back, never resent |
| Local host             | `create-clockify-addon --host` runs the add-on against the twin and can make it send all 51 webhook events of the manifest schema, gated by the chosen plan and role (`--trigger <event>`)                                                                                                                                                                                                                                                                                       |
| Plans and roles        | `--ready --plan PLAN` checks the add-on's operations against a plan; `planGuard` from `@apet97/clockify115-sdk` refuses a call the plan or settings would refuse, and `checkRole` gives the measured answer for a role                                                                                                                                                                                                                                                           |
| Deploy                 | Workers spec projects have `npm run deploy`: it verifies, creates the D1 database, deploys with `wrangler` and checks the deployed `/manifest`                                                                                                                                                                                                                                                                                                                                   |

Measured add-on token facts: a call outside the manifest's scopes answers 401, the component (iframe) token lives
30 minutes, and a reinstall issues a new token with a new `addonId`. See [token validation](addon-sdk/docs/token-validation.md#measured-claims).

The package has no entity client of its own: `ctx.clockify` is the Clockify SDK, limited to the operations that a handler declares. [Product surface](docs/maintainers/product-surface.md) gives the exact boundary.

## Packages and runtimes

| Package                                                                                  | Purpose                                                                                      | Distribution   |
| ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | -------------- |
| [`@apet97/clockify-addon-sdk`](https://www.npmjs.com/package/@apet97/clockify-addon-sdk) | Manifests, routing, verification, adapters, storage contracts, client helpers, UI primitives | ESM + CommonJS |
| [`create-clockify-addon`](https://www.npmjs.com/package/create-clockify-addon)           | CLI and typed API that start, generate and check Node or Worker projects                     | ESM            |

The SDK root is runtime-neutral. Import the host integration explicitly:

| Runtime         | Import                                        |
| --------------- | --------------------------------------------- |
| Node.js HTTP    | `@apet97/clockify-addon-sdk/adapters/node`    |
| Express         | `@apet97/clockify-addon-sdk/adapters/express` |
| Fetch / Workers | `@apet97/clockify-addon-sdk/adapters/fetch`   |

To add the SDK to an existing project, install it from npm. Until version 2 is on npm, this installs 1.3.1. To use what this page describes, [pack the source](addon-sdk/README.md#unreleased-changes) instead.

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

`create-clockify-addon` built each example from its `addon.spec.json`. `npm run verify:examples` checks each example against its spec, runs its tests and checks that they notice [planted bugs](create-clockify-addon/README.md#planted-bugs). `npm run bench` measures the SDK hot paths.

| Example                                                                                                                                                    | What it does                                                                                                                                                                                                                                                        |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`required-fields-audit`](examples/required-fields-audit/addon.spec.json), [`required-fields-audit-pg`](examples/required-fields-audit-pg/addon.spec.json) | A sidebar component, a settings page, webhooks, a backfill job and an SVG icon. The second uses PostgreSQL. [`examples/e2e`](examples/e2e/src/harness.ts) is a test fixture without a spec: it runs both against the Clockify emulator.                             |
| [`retainer-pace`](examples/retainer-pace/README.md)                                                                                                        | Keeps the hours of each client or project retainer in a projection of the time entries. Shows the pace in a sidebar and a Projects tab, with the amounts from the detailed report.                                                                                  |
| [`calendar-import`](examples/calendar-import/README.md)                                                                                                    | Each person brings their own private calendar into Clockify. Rules choose the project, and one button accepts a checked day or week. A moved event changes its one entry, and an edit in Clockify wins.                                                             |
| [`time-ledger`](examples/time-ledger/README.md)                                                                                                            | The smallest add-on with a projection: a copy of the finished time entries that the SDK keeps correct, and a sidebar that counts them.                                                                                                                              |
| [`client-approval`](examples/client-approval/README.md)                                                                                                    | Gives a client contact a one-time link to approve or reject a submitted timesheet. Keeps the decision and an audit trail for the managers.                                                                                                                          |
| [`approval-payroll`](examples/approval-payroll/README.md)                                                                                                  | Sends each week through manager approval and confirmation by a different payroll officer. Reopens or flags the week when approved time changes. Exports it once to a payroll system, also across lost answers and restarts.                                         |
| [`budget-alerts`](examples/budget-alerts/README.md)                                                                                                        | Reads project time and money estimates. Raises one alert each time use crosses a threshold in a budget period. Posts it once, signed, to a configured webhook URL. Lists it in a sidebar where admins acknowledge it.                                               |
| [`client-rates`](examples/client-rates/README.md)                                                                                                          | Keeps the hourly rates of a client on all of its projects, for everybody and for single people. Knows after a lost answer or a move which rate is its own. Lists each rate that a person set, and an admin decides.                                                 |
| [`approval-nudges`](examples/approval-nudges/README.md)                                                                                                    | Runs as a Cloudflare Worker with a D1 database. Reminds people in Slack of a timesheet that is not submitted, and managers of those to approve, in each person's own morning and never on a day off. A tab on the time-off page says who gets no reminder, and why. |
| [`workspace-doctor`](examples/workspace-doctor/README.md)                                                                                                  | Explains wrong amounts, missing entries, rounding and time-zone surprises from the records it reads. It never writes.                                                                                                                                               |
| [`data-feeds`](examples/data-feeds/README.md)                                                                                                              | An admin defines a data set and pulls it as JSON or CSV from a revocable URL. The URL serves only while that admin keeps access. Money stays per currency, and unknown values stay unknown.                                                                         |
| [`csv-time-import`](examples/csv-time-import/README.md)                                                                                                    | An admin chooses a CSV file, checks a preview of each row and starts the import. A background job writes the entries and goes on after a stop.                                                                                                                      |
| [`migration-kit`](examples/migration-kit/README.md)                                                                                                        | Imports time from another time tracker or a CSV file, with historical rates. The mapping of names is locked and the preview must be current. A final check compares the result with the source.                                                                     |
| [`weekly-report`](examples/weekly-report/README.md)                                                                                                        | Builds a report of each full week: time, billable time and amount of each project and user. Keeps the reports on an admin page and can post each one, signed, to a webhook URL.                                                                                     |
| [`long-entry-flag`](examples/long-entry-flag/README.md)                                                                                                    | Tags each finished time entry above a threshold, and takes the tag away when an edit makes the entry short. An admin page lists this week's entries. The [request workflow](docs/guides/request-to-addon.md) made it.                                               |
| [`short-entries`](examples/short-entries/README.md)                                                                                                        | Lists the finished time entries below a minimum on an admin page. The request workflow made it too.                                                                                                                                                                 |

## Verification and trust

`npm run proofs` lists the checks and their purpose. `npm run proofs:check` confirms that the listed commands exist.

The checks test what users install, not only the workspace source:

- publint and Are The Types Wrong check both packed artifacts.
- Installed ESM, CommonJS and TypeScript consumers import the packed SDK.
- Projects of each shape, and of each runtime with each store, are generated from tarballs and checked. Node and Worker projects are also started.
- Generated manifests are validated, and failure paths are tested.
- Vendored schemas and public API declarations are checked for drift.
- Bounded [formal checks](docs/maintainers/quality-gates.md#independent-checks) test storage, leases, client retries, webhook authentication, registration, the bridge, jobs and definitions. Pinned TLC checks the webhook and job models.

Prepare the [integration dependencies and test database](docs/maintainers/quality-gates.md). Then run the canonical gate:

```bash
npm run ci:verify
```

For a new version, maintainers run `npm run release:verify` before publication and `npm run verify:registry` after it. [Quality gates](docs/maintainers/quality-gates.md), [Release evidence](docs/maintainers/release-readiness.md) and [Marketplace coverage](docs/maintainers/marketplace-coverage.md) give the proof boundaries.

## Development

You need Node 24.15 or later to build an add-on: this repository, the creator and every generated project use it. The published packages also run in an application on Node 22.13 or later. The Clockify client and the testkit come from the `clockify-ts-sdk` commit that `.clockify-ts-sdk-ref` names; [Build your first add-on](#build-your-first-add-on) shows the setup.

```bash
npm run local:setup     # link the Clockify SDK: a checkout next to this one, else the pinned commit, fetched and built
npm run verify:quick    # while you edit: only what the changed files can affect
npm test -w @apet97/clockify-addon-sdk -- tests/<file>.test.ts   # one test file
npm run verify:full     # before a push: all tests except those of the examples, lint, and the docs, generated and formal checks
```

`npm run proofs` lists the checks with their purposes. [AGENTS.md](AGENTS.md) has the rules: the hard limits, the generated files and how a change is delivered.

Issues and pull requests are welcome. Report vulnerabilities privately as [SECURITY.md](SECURITY.md) describes.

## License and project status

MIT licensed. Clockify and CAKE.com are trademarks of their respective owners.
