# Architecture

Internal runtime and package boundaries. The builder flow is in [How an add-on works](../how-an-addon-works.md).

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

- Adapters normalize host input and serialize the final `AddonResponse`.
- Node and Fetch enforce the SDK body limits. Express leaves parsing and limits to the host.
- The router selects the route. Then the Clockify wrappers verify signature, event and installation context before application code runs.
- In a generated project, `src/addon.ts` builds the manifest and registers routes. `src/index.ts` starts Node with `createNodeHttpAddonServer`, or exports the Worker `fetch()` through `handleFetchRequest`.

## Package subpath boundary

No runtime imports code of another runtime. [Entry points](../../addon-sdk/docs/api-reference.md#entry-points) lists every subpath.

- The root entrypoint aggregates the shared routing contracts and the `/clockify` and `/client` surfaces.
- `/clockify` exports Clockify add-on modules only: manifests, verification, security, lifecycle, storage primitives, request IDs and error redaction.
- `/adapters/node`, `/adapters/express` and `/adapters/fetch` isolate host integration. The legacy `/adapters` aggregate remains available for package consumers but is Node-oriented.
- `/client` exports the Fetch-based `ClockifyAddonClient` for token exchange, settings and generic authenticated transport. Entity REST APIs stay in `clockify-ts-sdk`.
- `/ui` is browser-only and fails closed without the exact Clockify parent origin.
- `/clockify115` binds the optional entity client to verified service origins, one workspace and the operations of a handler. It guards writes immediately before dispatch.
- `/stores/sql` defines portable statements and migrations. `/stores/sqlite`, `/stores/postgres` and `/stores/d1` implement the database and the installation, settings and lease stores. `/jobs` uses the SQL contract for ownership, state transitions and row recovery.
- `/define` compiles handlers, subscriptions and settings into a manifest and a routing plan. `/runtime/node` and `/runtime/worker` own host startup.

The root entrypoint must bundle for browser and Worker targets without `node:*` imports. A persistent adapter of the store and lease interfaces must make distributed claims atomically: an unguarded read-then-write is not valid.

## The Clockify SDK and testkit in a checkout

`@apet97/clockify115-sdk` and `@apet97/clockify115-testkit` are built from `clockify-ts-sdk`. A checkout does not install them from npm. `.clockify-ts-sdk-ref` pins the commit.

- `scripts/sdk-pin.mjs` owns the pin and `locateSdk()`, the one place that chooses the checkout. It takes `CLOCKIFY_TS_SDK_DIR` first, then a sibling `../clockify-ts-sdk` (both are the paired mode, for work on both repositories), then `.sdk/<pin>/clockify-ts-sdk` (the fetched mode).
- `scripts/pair.mjs` owns `npm run local:setup`, which fetches and builds the pinned commit in the fetched mode and links both packages into `node_modules`. It also owns the build record and `pair:check`.
- Scripts that pack or read the SDK (`verify:scaffolds`, `verify:quick-start`, the benchmark) follow the link in `node_modules`, so they use what the tests use.

CI runs `npm run local:setup` in the fetched mode and caches `.sdk/` under a key of the runner OS and the pin. See [Quality gates](quality-gates.md) for both modes and their checks.

## Validator bundle contract

`clockify-manifest-validation.ts` statically imports the six generated validators for schemas 1.2 through 1.6, 1.5.1 included. `validateClockifyManifest` and `assertClockifyManifest` dispatch synchronously. `finalizeClockifyAddon(addon)` runs the final schema and Marketplace validation after registration. Bundlers can tree-shake unused validation exports. The root barrel also reaches `generated/manifest-schemas.ts` (namespace `generated`), although no validation path reads it.

This synchronous API is intentional. Keep the generated files and their root-barrel exports aligned with the generator. Never edit `generated/manifest-schemas.ts` or `generated/index.ts` by hand. A change to this API or export boundary starts from `scripts/generate-clockify-manifest.ts` or the validation API. Then run `npm run generate` and the generated-drift verification together.
