# Architecture

This maintainer reference describes internal runtime and package boundaries. Builder flow belongs
in [How an add-on works](../how-an-addon-works.md).

## Request and host boundaries

```text
Clockify request
  -> Node / Fetch / Express adapter
  -> shared request normalization and body limits
  -> exact router
  -> Clockify verification wrapper
  -> application handler
  -> AddonResponse
```

Adapters normalize host input and serialize the final `AddonResponse`. Node and Fetch enforce SDK
body limits; Express leaves parsing and limits with the host. The exact router selects the route,
then Clockify wrappers verify signature, event, and installation context before application code.

Generated projects preserve a shared `createAddon` versus host bootstrap split. `src/addon.ts`
builds the manifest and registers routes; runtime-specific `src/index.ts` starts Node with
`createNodeHttpAddonServer` or exports Worker `fetch()` through `handleFetchRequest`.

## Package subpath boundary

`@apet97/clockify-addon-sdk` is layered so a runtime never imports code for another runtime.

- The root entrypoint aggregates shared routing contracts plus the `/clockify` and `/client`
  surfaces for consumers that prefer one import.
- `/clockify` exports Clockify add-on modules only. These cover manifests, verification,
  security, lifecycle, storage primitives, request IDs, and error redaction.
- `/adapters/node`, `/adapters/express`, and `/adapters/fetch` isolate host integration. The legacy
  `/adapters` aggregate remains available for package consumers but is Node-oriented.
- `/client` exports the Fetch-based `ClockifyAddonClient` for Marketplace-specific token exchange,
  settings, and generic authenticated transport. Entity-specific Clockify REST APIs remain in the
  separate `clockify-ts-sdk` project.
- `/ui` is browser-only and fails closed unless the exact Clockify parent origin is supplied.
- `/testing` generates local RS256 keys, signs test tokens, and builds request and installation fixtures.
- `/clockify115` binds the optional entity client to verified service origins, one workspace,
  and the operations allowed for a handler. It guards writes immediately before dispatch.
- `/stores/sql` defines portable statements and migrations. `/stores/sqlite`, `/stores/postgres`,
  and `/stores/d1` implement the database and provide installation, settings, and lease stores.
  `/jobs` uses the SQL contract for ownership, state transitions, and row recovery.
- `/define` compiles handlers, subscriptions, and settings into a manifest and routing plan.
  `/runtime/node` and `/runtime/worker` own host startup. `/ui/component` renders component
  documents and provides browser mounting and action helpers. `/ui/blocks` renders escaped tables,
  lists and forms and owns the page script and style that run them.

The root entrypoint must continue to bundle for browser/Worker targets without `node:*` imports.
Persistent implementations may adapt the store and lease interfaces, but distributed claims must be
atomic; an unguarded read-then-write is not a valid distributed adapter.

## The Clockify SDK and testkit in a checkout

`@apet97/clockify115-sdk` and `@apet97/clockify115-testkit` are built from `clockify-ts-sdk`.
A checkout does not install them from npm. `.clockify-ts-sdk-ref` pins the commit.

- `scripts/sdk-pin.mjs` owns the pin and `locateSdk()`, the one place that says which checkout
  this repository uses. The order is: the folder in `CLOCKIFY_TS_SDK_DIR`, a sibling
  `../clockify-ts-sdk` (both are the paired mode, for work on both repositories), then
  `.sdk/<pin>/clockify-ts-sdk` (the fetched mode).
- `scripts/pair.mjs` owns `npm run local:setup`, which fetches and builds the pinned commit in
  the fetched mode and links both packages into `node_modules`. It also owns the build record
  and `pair:check`.
- A script that packs or reads the SDK (`verify:scaffolds`, `verify:quick-start`, the benchmark)
  follows the link in `node_modules`, so it uses what the tests use.

CI runs the same `npm run local:setup` in the fetched mode and caches `.sdk/` under a key made
of the runner OS and the pin. [Quality gates](quality-gates.md) describes both modes and their
checks.

## Validator bundle contract

`clockify-manifest-validation.ts` statically imports the six generated validators for schemas 1.2 through 1.6,
including 1.5.1. `validateClockifyManifest` and `assertClockifyManifest` dispatch synchronously.
The standalone `finalizeClockifyAddon(addon)` lets applications opt into final schema and
Marketplace validation after registration. Bundlers can tree-shake unused validation exports. `generated/manifest-schemas.ts` is also always reachable through the root barrel
(`generated` namespace), though nothing in the runtime validation path reads it.

This is an intentional synchronous API contract. Keep the generated files and their root-barrel
exports aligned with the generator; do not hand-edit `generated/manifest-schemas.ts` or
`generated/index.ts`. Any future API or export-boundary change must start from
`scripts/generate-clockify-manifest.ts` or the validation API, then run `npm run generate` and
generated-drift verification together.
