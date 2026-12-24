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
- In a generated project, `src/generated/addon.ts` holds the `defineAddon` definition, made from `addon.spec.json`. `src/index.ts` starts it with `serve` of `/runtime/node`, or exports `worker` of `/runtime/worker`.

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

## Rules for the SDK runtime

[AGENTS.md](../../AGENTS.md#stable-engineering-rules) has the rules for secrets, logs, repeated writes, service hosts and generated files. These are binding too.

- Put Node, Express and Fetch behavior behind adapter subpaths.
- For `INSTALLED`, verify the signed request and the matched payload before you store `authToken` and `apiUrl`. Store the verified signed `backendUrl` in its own field, in the same atomic write.
- Treat the component `auth_token` as transient.
- Before you handle a webhook delivery, verify the event, the signed installation context and the stored expected webhook token.
- Process `DELETED` cleanup with the documented unconditional lifecycle semantics.
- Use Web Crypto for portable cryptography. Load `jose` only with dynamic imports, so that installed ESM and CommonJS consumers work.
- Registration is atomic. Initialize an omitted manifest descriptor array only after its route binds. An identical declaration can be reused. A conflict leaves the router and the manifest unchanged.
- Verify the Clockify JWT algorithm, issuer, type, subject, expiration profile, event and installation context at the correct boundary.
- A webhook route has exactly one source, fixed or lookup, for its stored expected token.
- Browser messaging matches the exact trusted origin and source.
- Body limits: Node and Fetch behave the same for declared and streamed bodies. The host application owns Express body limits. Reject a malformed size before application error handling, and an oversized body before dispatch.
- A safe read can retry transient failures and a `429` within one budget per call.
- After Clockify's own rate-limit refusal, `writeOnce`, `ClockifyAddonClient` and the SDK's `runWrite` send the write again after a pause, a bounded number of times. `ClockifyAddonClient` resends a write only then. `writeOnce` also resends a request that never left the add-on.
- A write through a job's `ctx.clockify` checks the job's fence before each send. `writeOnce` and `runWrite` call `beforeResend` when the caller gives it. `ClockifyAddonClient` checks no fence.
- A caller abort is terminal. Keep the timeout bounds validated.
- Before backoff, cancel each discarded retry body, so that it cannot replace the intended result.
- Encode every dynamic path segment. Reject empty and dot-only segments before transport.
- Use `X-Addon-Token`, not `Authorization`, for Clockify add-on calls.
- Runtime manifest validation uses generated static Draft-04 validators. Add no runtime AJV compiler and no string code generation.
- When validator generation changes, keep `addon-sdk/THIRD_PARTY_NOTICES.md` and its packed consumer check.
- The ESLint rule `repo/no-after-use-effect` rejects `afterUseEffect`. Use the supported subscription APIs.

## Clockify facts the SDK relies on

Measured on developer.clockify.me unless marked. Details: [token validation](../../addon-sdk/docs/token-validation.md#measured-claims), [calling Clockify](../guides/calling-clockify.md), [local host](../guides/local-host.md).

- A call outside the manifest's scopes answers 401 `Addon with id <id> does not have permission <SCOPE>.`, not the documented 403.
- The owner's component (iframe) token lives 30 minutes and has no time zone claim. The installation token lives 100 years.
- Clockify refuses the new installation token with 401 (code 4017) until the add-on has answered `INSTALLED`, and accepts it 1 to 2 ms after the answer (two installations). `TOKEN_ACTIVATION_MS` holds the limit that a job waits.
- Uninstall revokes the installation token at once (401, code 4017). A reinstall issues a new token with a new `addonId` and the same `user`. Store the token from every `INSTALLED`. Never key data by `addonId` alone.
- Clockify's own 429 (`message` "Too many requests!" or "Too many requests") refuses a write before it applies it (owner-stated, from a production measurement).
- The time-entry list reads its `start` and `end` on the caller's clock, not as instants. `create-clockify-addon --check` reports a direct call that sends them as `E_RAW_TIME_WINDOW` ([creator README](../../create-clockify-addon/README.md)).
- The plan and the caller's role change answers. The local host and `--ready --plan PLAN` use the peer SDK's plan matrix (`spec/model/plans.json`) and measured role table (`spec/model/roles.json`). Owner and admin answer the same, except that an admin cannot deactivate other admins or the owner.
- The local host can make the twin send every webhook event of the manifest schema. Events that no public API can drive are built to the SDK codecs. Check the fields that your handler needs against a real delivery through the tunnel.
- Workers spec projects deploy with `npm run deploy` (`create-clockify-addon --deploy`). It refuses to deploy when `npm run verify` fails.
