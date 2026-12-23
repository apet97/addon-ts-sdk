# Deployment and Operations

The SDK gives the runtime and the Node and Fetch adapters. Your deployment owns process startup, public HTTPS, configuration, durable state, logging, health checks, queues and incident response. A valid manifest on your machine does not prove that Clockify can reach or embed the deployed application.

Clockify calls the public origin for `GET /manifest`, component `GET` requests, and lifecycle and webhook `POST` requests. These requests can carry credentials in query values or headers. Requests arrive concurrently, and webhook deliveries can repeat. Thus production storage and leases must work across processes and regions.

## Production requirements

- Set an HTTPS `PUBLIC_BASE_URL` without credentials, and the exact `CLOCKIFY_PARENT_ORIGIN`. `resolveClockifyPublicOrigin()` takes the origin from the request only with an explicit local opt-in and only for canonical loopback hosts.
- Use `ALLOW_LOCAL_REQUEST_ORIGIN` and `ALLOW_EPHEMERAL_STORAGE` only for explicit local development.
- Use a durable encrypted installation store and a durable, transactional, owner-checked lease store.
- Keep encryption keys outside the data store. Define backup, rotation, restore and regional consistency.
- Limit the request body in one place. The Node and Fetch adapters read and limit it before dispatch (default 1 MiB). The Express adapter has no limit: it trusts `req.body`, so set `app.use(express.json({ limit: "1mb" }))` before the add-on handler.
- Supply your own logger, database, queue and monitoring.
- Log adapter source, method, route pathname, status, duration and a non-secret correlation ID. Never log query strings, full URLs, `auth_token`, signatures, lifecycle tokens, installation or webhook tokens or `X-Addon-Token`. Do not log bodies by default.
- Add liveness and readiness checks. Monitor sustained 401, 413, 5xx and 503 rates, storage and token-lookup failures, lease contention and loss, webhook latency and installation cleanup.

Router and adapter failures become stable responses and reach `onError`. A defined add-on without `onError` writes each failure to stderr as one redacted line. See [Handled errors](../../addon-sdk/docs/routing.md#handled-errors).

## Deploy a Workers project

A spec project on the Worker runtime has `npm run deploy` (`create-clockify-addon --deploy`). It deploys to the Cloudflare account of `wrangler login`, as the Worker named in `wrangler.toml`. Thus every deploy replaces the same Worker at the same URL.

1. It stops while a question of `addon.spec.json` has `"by": "open"`. Then it runs `npm run verify` and stops if it fails. `npm run deploy -- --force` deploys without `npm run verify` and says so.
2. On the first deploy, it finds or creates the D1 database of `wrangler.toml` and writes its ID over the placeholder. On a later one, it reads from the database which `migrations` ran, and does not deploy when the spec has other statements for one of them. With a `migrations/` folder of SQL files, it runs `wrangler d1 migrations apply <database> --remote`. The Worker applies the SDK tables and the spec's `migrations` on its first request, in step 5.
3. If the Worker has no `ADDON_KEY` secret, it sends one: `ADDON_KEY` from the environment, or 32 new random bytes. The key goes to Cloudflare through a private temporary file that is then deleted. It is never printed or written to the project. A redeploy keeps the secret. For the `outside` services and `variables` of the spec, it takes each secret and address from the environment and the other variables from `[vars]` in `wrangler.toml`. If one is missing or malformed, it names it and does not deploy.
4. It bundles `src/index.ts` into `dist/deploy`, with the same build as the workflow preview, and runs `wrangler deploy`. Without `PUBLIC_BASE_URL` under `[vars]`, the first deploy learns the `workers.dev` URL, writes it there and deploys again. Without `CLOCKIFY_PARENT_ORIGIN` there, the Worker runs for a developer workspace (`https://developer.clockify.me`, `DEVELOPER_MODE=true`). For the production app, set `CLOCKIFY_PARENT_ORIGIN = "https://app.clockify.me"` under `[vars]`.
5. It requests the deployed `/manifest`. It checks for 200, a valid manifest, the project's key and the deployed URL as `baseUrl`, then prints the URL to paste into Clockify's install by URL. If the check fails, it exits with code 1.

Output from Wrangler and `npm run verify` appears only on a failure, with tokens and the key replaced. `.dev.vars` still overrides `wrangler.toml` for `npm start`.

To remove a deployed add-on, uninstall it in Clockify. Then run `wrangler delete --name <worker>` and `wrangler d1 delete <database>`.

### Node recipe

A Node project has no deploy command, because the host is yours. Do the steps by hand:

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

For PostgreSQL, omit `--external:pg --external:pg-native`, so that the driver is bundled. `--workflow preview` writes the same bundle with a Dockerfile.

## Startup, health and shutdown

The generated Node entry point loads an optional local `.env` when you start it directly. A host can supply the variables in the process environment. `PORT` is a decimal integer in `0..65535`, default `8080`, and startup reports the bound port. `PORT=0` takes a free port.

Probe the running service before you install it:

```bash
curl --fail-with-body "${PUBLIC_BASE_URL}/healthz"
curl --fail-with-body "${PUBLIC_BASE_URL}/manifest"
```

- The generated Node add-on registers `GET /healthz`. The Worker template has no health route.
- `/healthz` requires a parent origin. With all features, it also requires an installation store, an idempotency store with `claimState` and an `onWebhook` handler (optional in ephemeral mode).
- `readinessCheck` of `startNodeAddon(environment, dependencies)` probes your database or queue after those checks.
- Ready gives HTTP 200 and `{"status":"ok"}`. A failed or throwing check gives HTTP 503 and `{"status":"unavailable"}`.
- On `SIGTERM` or `SIGINT`, the Node bootstrap marks the service unready, stops accepting connections and gives active requests ten seconds. Then it closes them.
- The Worker entry point uses `createWorker(dependencies)` and the lifecycle of the platform.

## Failure behavior

| Condition                                                                | Result                                                                                                           |
| ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| Missing or invalid production `PUBLIC_BASE_URL`                          | Fails closed. It never trusts the request host.                                                                  |
| Node or Fetch request over the body limit                                | `413`. A malformed declared length gives `400`.                                                                  |
| Component or lifecycle route without parent origin or installation store | `503`, after successful verification                                                                             |
| Missing expected webhook token                                           | `401` before the handler                                                                                         |
| In-memory installation or lease store                                    | State is lost on restart, and instances cannot coordinate. Do not use it in production.                          |
| Unexpected handler, router or adapter error                              | `500`. Report it through a redacted `onError`.                                                                   |
| A job that throws                                                        | It ends `failed` with the receipt error `The job failed.`. `onError` gets the error, the job, and the workspace. |

## Public key rotation

`createClockifySignatureParser(addonKey)` uses the bundled platform key. One test hashes its DER/SPKI bytes against the pinned SHA-256. Another compares its PEM with the vendored Marketplace authentication snapshot, when that is present. Both use local inputs, so confirm a rotation date and the new fingerprint with Clockify.

- **Single-key cutover:** at the agreed time, upgrade the SDK or pass `createClockifySignatureParser(addonKey, { publicKey: newKeyPem })`. That parser accepts the new key only.
- **Overlap period:** accept both pinned keys explicitly, with the same issuer, subject, algorithm, expiration and installation policy. Test tokens of each signer during the window. At its end, remove the old key and confirm that old signatures are rejected.

## Prove it

Verify both runtime families from packed artifacts:

```bash
npm run verify:scaffolds
npm run ci:verify
```

These local gates are not Marketplace proof. Before a release, use an authenticated Clockify developer workspace: fetch the deployed manifest, install the add-on, load the iframe, deliver a webhook and delete the installation. Record the source SHA and the environment. CI, localhost probes, local `workerd` probes, Wrangler dry-runs and old receipts prove only what they ran.

## Reference

- [Getting started](../getting-started.md)
- [Creator package reference](../../create-clockify-addon/README.md)
- [Runtime adapters](../../addon-sdk/docs/routing.md)
- [Quality gates](../maintainers/quality-gates.md)
- [Marketplace coverage and live evidence](../maintainers/marketplace-coverage.md)
- [Source of the generated project](../../create-clockify-addon/src/project.mjs)
