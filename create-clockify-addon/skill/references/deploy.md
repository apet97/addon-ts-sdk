# Deploy

On Node, `npm start` runs `node --env-file-if-exists=.env --import tsx src/index.ts`. Set the variables in the host environment, or in `.env` on Node and `.dev.vars` on Workers.

| Variable                     | Runtime      | Meaning                                                                                                                                   |
| ---------------------------- | ------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `PUBLIC_BASE_URL`            | Node, Worker | The public HTTPS origin of the add-on, as in the manifest URL.                                                                            |
| `ALLOW_LOCAL_REQUEST_ORIGIN` | Node, Worker | `true` lets a local Worker take its origin from a loopback request. Local development only.                                               |
| `CLOCKIFY_PARENT_ORIGIN`     | Node, Worker | The exact Clockify origin that frames the pages: `https://app.clockify.me`, or `https://developer.clockify.me` for a developer workspace. |
| `DEVELOPER_MODE`             | Node, Worker | `true` only with the parent origin `https://developer.clockify.me`. Startup refuses any other pair.                                       |
| `PORT`                       | Node         | The listen port. The default is 8080. `0` takes a free port.                                                                              |
| `DATABASE_URL`               | Node         | The PostgreSQL connection URL.                                                                                                            |
| `DATABASE_PATH`              | Node         | The SQLite file.                                                                                                                          |
| `ALLOW_EPHEMERAL_STORAGE`    | Node, Worker | `true` keeps data in memory when no database is set. The data is lost when the process stops. Local development only.                     |
| `ADDON_KEY`                  | Node, Worker | 32 random bytes in base64. It encrypts the stored tokens of SQL stores. Keep it stable, in a secret store.                                |
| `OUTSIDE_LOCAL_ORIGIN`       | Node, Worker | A loopback origin that gets every call to an outside service. Tests and local runs only.                                                  |

`.env.example` lists the variables in `variables` of the spec and those of the services in `outside`. The add-on does not start while one is missing or malformed. `npm run deploy` takes a secret or an address from its own environment and stores it as a Worker secret. It reads the other ones under `[vars]` in `wrangler.toml`.

A Worker project deploys with `npm run deploy`, to the Cloudflare account that `wrangler login` signed in to. It runs `npm run verify` and refuses to deploy when it fails (`npm run deploy -- --force` deploys anyway). On the first deploy it creates the D1 database and writes its ID over the placeholder in `wrangler.toml`, sets `ADDON_KEY` as a Worker secret (from the environment, or new random bytes) and writes the `workers.dev` URL to `PUBLIC_BASE_URL` under `[vars]`. It applies a `migrations/` folder with `wrangler d1 migrations apply`; the SDK applies the spec's `migrations` on the Worker's first request. Then it checks that the deployed `/manifest` answers 200 and validates, and prints the URL to install by URL in Clockify. It never prints a secret. Without `CLOCKIFY_PARENT_ORIGIN` under `[vars]`, the Worker runs for a developer workspace. Keep the cron trigger for scheduled jobs and never put `ADDON_KEY` in `wrangler.toml`.

A Node project has no deploy command: run `npm run verify`, bundle `src/index.ts` with esbuild (`--platform=node --format=esm`) and start it on your host with the variables above. The deployment guide in the repository has the exact commands.

Clockify allows an add-on 50 requests per second in one workspace, counting every isolate and process together. On D1 and PostgreSQL the request budget (`requestBudget`, 40 per second by default) is shared through the database, so any number of Worker isolates or Node processes stay under it. On SQLite it is per process: run one process per database file, or set `requestBudget: { shared: true }` when several share it.

Failure reports:

- `logAddonError`: Write an add-on failure to stderr as one redacted line. The runtime uses it when the application passes no onError.
- `AddonStorageError`: A storage failure the SDK describes itself, such as stored credentials that the configured codec cannot read.

Pass `onError` to `serve` or `worker` to send failures elsewhere. To change `ADDON_KEY`, pass `createRotatingClockifyTokenCodec(newCodec, oldCodec)` as the codec. It writes with the new key and reads with either key.

To install, open the Developer Portal and add `${PUBLIC_BASE_URL}/manifest`. Clockify reads the manifest over public HTTPS, so expose a local server with a tunnel. In a developer workspace, set `CLOCKIFY_PARENT_ORIGIN=https://developer.clockify.me` and `DEVELOPER_MODE=true`.
