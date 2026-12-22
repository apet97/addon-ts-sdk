# Deployment and Operations

## Mental model

The SDK provides a framework-neutral add-on runtime plus Node and Fetch adapters. Your deployment
owns process startup, public HTTPS, configuration, durable state, logging, health checks, queues,
and incident response. A locally valid manifest is necessary but is not evidence that Clockify can
reach or embed the deployed application.

## What Clockify sends

Clockify reaches the public origin for `GET /manifest`, component `GET` requests, and lifecycle and
webhook `POST` requests. Those requests can contain credentials in query values or headers and can
contain bodies up to the application's configured adapter limit.

Traffic can arrive concurrently and webhook deliveries can repeat, so production storage and lease
semantics must hold across processes and regions, not only inside one JavaScript instance.

## What the SDK does

The creator emits two bootstraps:

- Node passes the shared add-on to `createNodeHttpAddonServer()`.
- Worker/Fetch passes each standard `Request` to `handleFetchRequest()`.

`resolveClockifyPublicOrigin()` requires an explicit HTTPS `PUBLIC_BASE_URL` for production. A
request-derived origin is available only with explicit local opt-in and only for canonical loopback
hosts. The Node and Fetch adapters enforce a configurable body limit before dispatch; the default is
1 MiB. The Express adapter enforces no limit of its own — it trusts `req.body` exactly as Express
already produced it, so set one with `app.use(express.json({ limit: "1mb" }))` (or equivalent)
before the add-on handler.

The SDK contains router and adapter failures as stable responses and offers `onError` hooks.
Without `onError`, a defined add-on writes each failure to stderr as one redacted line through
`logAddonError`.
The application supplies its logger, database, queue and monitoring service.

## What your application must do

Provide an HTTPS public origin without credentials and set the exact `CLOCKIFY_PARENT_ORIGIN` for
iframe responses. Keep `ALLOW_LOCAL_REQUEST_ORIGIN` and `ALLOW_EPHEMERAL_STORAGE` limited to explicit
local development.

Use a durable encrypted installation store and a durable, transactional owner-checked lease store.
Manage encryption keys outside the data store and define backup, rotation, restore, and regional
consistency policy.

Choose one body owner:

- The Node and Fetch adapters read, bound, and normalize the body before dispatch.
- An Express host owns parsing and its body-size limit, then passes the parsed body to
  `createExpressAddonHandler()`.

Emit structured logs with fields such as adapter source, method, route pathname, status, duration,
and a non-secret correlation ID. Never log query strings, full request URLs, bodies by default,
`auth_token`, signatures, lifecycle tokens, installation/webhook tokens, or `X-Addon-Token`.

Expose host-owned liveness and readiness checks. Monitor sustained 401/413/5xx/503 rates, storage
and token-lookup failures, lease contention/loss, webhook latency, and installation cleanup results.

## Deploy a Workers project

A spec project on the Worker runtime has `npm run deploy` (`create-clockify-addon --deploy`). It
deploys to the Cloudflare account that `wrangler login` signed in to, as the Worker named in
`wrangler.toml`, so every deploy replaces the same Worker at the same URL:

1. It runs `npm run verify` and refuses to deploy when it fails. `npm run deploy -- --force`
   deploys anyway and says so.
2. On the first deploy it finds or creates the D1 database named in `wrangler.toml` and writes its
   ID over the placeholder. When the project has a `migrations/` folder of SQL files, it runs
   `wrangler d1 migrations apply <database> --remote`. The SDK tables and the spec's `migrations`
   are applied by the Worker itself on its first request, which step 5 makes.
3. When the Worker has no `ADDON_KEY` secret, it sends one with the deploy: `ADDON_KEY` from the
   environment, or 32 new random bytes. The key goes to Cloudflare through a private temporary file
   that is deleted afterwards. It is never printed or written to the project. A redeploy keeps the
   existing secret.
   For the services in `outside` and the `variables` of the spec, it takes each secret and address from
   the environment and reads the other variables under `[vars]` in `wrangler.toml`. It refuses to deploy when one is
   missing or malformed, and names it.
4. It bundles `src/index.ts` into `dist/deploy` with the same build as the workflow preview and runs
   `wrangler deploy`. Without `PUBLIC_BASE_URL` under `[vars]` in `wrangler.toml`, the first deploy
   learns the `workers.dev` URL, writes it there and deploys again with it. Without
   `CLOCKIFY_PARENT_ORIGIN` there, the Worker runs for a developer workspace
   (`https://developer.clockify.me`, `DEVELOPER_MODE=true`). For the production app, set
   `CLOCKIFY_PARENT_ORIGIN = "https://app.clockify.me"` under `[vars]`.
5. It requests the deployed `/manifest`, checks that it answers 200, validates, and has the
   project's key and the deployed URL as `baseUrl`, and prints the URL to paste into Clockify's
   install by URL. The command exits with code 1 when the check fails.

Output from Wrangler and `npm run verify` appears only on a failure, with tokens and the key
replaced. `.dev.vars` still overrides `wrangler.toml` for `npm start`.

To remove a deployed add-on, uninstall it in Clockify, then run `wrangler delete --name <worker>`
and `wrangler d1 delete <database>`.

### Node recipe

A Node project has no deploy command, because the host is yours. The same steps by hand:

```bash
npm run verify                                     # stop here if it fails
npx esbuild src/index.ts --bundle --platform=node --target=node22 --format=esm \
  --external:pg --external:pg-native --outfile=dist/server.mjs \
  --banner:js='import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);'
# On the host, with ADDON_KEY from its secret store and DATABASE_PATH or DATABASE_URL set:
# Set the variables in .env.example too, when the project has that file.
PUBLIC_BASE_URL=https://addon.example.com CLOCKIFY_PARENT_ORIGIN=https://app.clockify.me \
  NODE_ENV=production node dist/server.mjs
curl --fail-with-body https://addon.example.com/manifest   # then install that URL in Clockify
```

For PostgreSQL, leave out `--external:pg --external:pg-native` so the driver is bundled. The
workflow's `--workflow preview` writes the same bundle with a Dockerfile.

## Startup, health, and shutdown

The generated Node entry point loads an optional local `.env` when started directly.
Hosts can supply configuration in the process environment. Startup validates `PORT` as a decimal
integer in `0..65535`, defaults to `8080`, and reports the bound port. Use `PORT=0` for an
OS-assigned port during testing.

Probe the running service and inspect the manifest before installing it:

```bash
curl --fail-with-body "${PUBLIC_BASE_URL}/healthz"
curl --fail-with-body "${PUBLIC_BASE_URL}/manifest"
```

The generated Node add-on registers `GET /healthz`. It requires a configured parent origin.
The all-features variant also checks for an installation store, an idempotency store with
`claimState`, and an `onWebhook` handler (optional in ephemeral mode). Supply
`readinessCheck` to `startNodeAddon(environment, dependencies)` to probe a database or queue
after those checks. A ready server returns HTTP 200 and `{"status":"ok"}`. A failed or throwing
check returns HTTP 503 and `{"status":"unavailable"}`.

On `SIGTERM` or `SIGINT`, the Node bootstrap marks the service unready and stops accepting
connections. It gives active requests ten seconds to drain, then closes remaining connections.
The Worker entry point uses `createWorker(dependencies)` and the platform’s process lifecycle.
Only the Node template registers the health route.

## Failure behavior

- Missing or invalid production `PUBLIC_BASE_URL` fails closed instead of trusting an arbitrary
  request host. Local request-origin resolution also fails unless explicitly enabled with a
  canonical loopback request URL.
- Node/Fetch requests above the configured limit return `413`; malformed declared body lengths
  return `400`. Express follows the host parser's behavior.
- The generated component and lifecycle routes return `503` after successful verification when
  the parent origin or installation store is missing. A missing expected webhook token returns
  `401` before its handler instead.
- In-memory installation or lease stores lose state on restart and cannot coordinate multiple
  instances. Treat that as unsupported production configuration, not an availability strategy.
- Unexpected handler/router/adapter errors become `500`; use redacted `onError` reporting to retain
  diagnostic context without changing the response contract.
- A job that throws ends `failed` with `The job failed.` as its receipt error. `onError` receives
  the thrown error with `context.source` set to `job`.

## Public key rotation

`createClockifySignatureParser(addonKey)` uses the bundled platform verification key.
The fingerprint test hashes its DER/SPKI bytes and compares the result to the pinned SHA-256.
When the vendored Marketplace authentication snapshot is present, a separate test compares
its PEM with the bundled key. Both checks use local inputs. Confirm a rotation date and the
new fingerprint independently with Clockify.

For a **single-key cutover**, switch to the new trusted public key at the agreed time, through
an SDK upgrade or `createClockifySignatureParser(addonKey, { publicKey: newKeyPem })`.
That parser accepts signatures from the selected key only.

For an **overlap period**, the application must explicitly accept both pinned keys. Configure
verification for each with the same issuer, subject, algorithm, expiration, and installation
policy. Test that tokens from each signer work during the window. At its end, remove the old
key and confirm old signatures are rejected.

## Prove it

Verify both generated runtime families from packed artifacts:

```bash
npm run verify:scaffolds
npm run ci:verify
```

Those local gates are not fresh Marketplace proof. Before a release, use an authenticated Clockify
developer workspace to fetch the deployed manifest, install the add-on, load the iframe, deliver a
webhook, exercise deletion, and record the exact source SHA and environment. Historical receipts,
localhost probes, CI, real local `workerd` route probes, and Wrangler dry-runs prove only the states
they actually exercised.

## Reference

- [Getting started](../getting-started.md)
- [Creator package reference](../../create-clockify-addon/README.md)
- [Runtime adapters](../../addon-sdk/docs/routing.md)
- [Quality gates](../maintainers/quality-gates.md)
- [Marketplace coverage and live evidence](../maintainers/marketplace-coverage.md)
- [Current scaffold source](../../create-clockify-addon/src/index.mjs)
