# Deploy

## Variables

On Node, `npm start` runs `node --env-file-if-exists=.env --import tsx src/index.ts`. Set the variables in the host environment, or in `.env` on Node and `.dev.vars` on Workers.

| Variable | Runtime | Meaning |
| --- | --- | --- |
| `PUBLIC_BASE_URL` | Node, Worker | The public HTTPS origin of the add-on, as in the manifest URL. |
| `ALLOW_LOCAL_REQUEST_ORIGIN` | Node, Worker | `true` lets a local Worker take its origin from a loopback request. Local development only. |
| `CLOCKIFY_PARENT_ORIGIN` | Node, Worker | The exact Clockify origin that frames the pages: `https://app.clockify.me`, or `https://developer.clockify.me` for a developer workspace. |
| `DEVELOPER_MODE` | Node, Worker | `true` only with the parent origin `https://developer.clockify.me`. Startup refuses any other pair. |
| `ADDON_KEY_NEW` | Node, Worker | The next `ADDON_KEY`, only while you change the key: the start saves all stored tokens and secrets with it. |
| `PORT` | Node | The listen port. The default is 8080. `0` takes a free port. |
| `LISTEN_HOST` | Node | The address to listen on. The default is `127.0.0.1`. Set `0.0.0.0` in a container, or behind a proxy on another machine. |
| `DATABASE_URL` | Node | The PostgreSQL connection URL. |
| `DATABASE_PATH` | Node | The SQLite file. |
| `ALLOW_EPHEMERAL_STORAGE` | Node, Worker | `true` keeps data in memory when no database is set. The data is lost when the process stops. Local development only. |
| `ADDON_KEY` | Node, Worker | 32 random bytes in base64. It encrypts the stored tokens of SQL stores. Keep it stable, in a secret store. |
| `OUTSIDE_LOCAL_ORIGIN` | Node, Worker | A loopback origin that gets every call to an outside service. Tests and local runs only. |

`.env.example` lists the variables of the spec: those in `variables` and those of the services in `outside`. The add-on does not start while one is missing or malformed.

## Deploy a Workers project

Keep the cron trigger in `wrangler.toml`, or scheduled jobs do not run and a failed set-up waits for the next event. One run of it serves about 75 installations with a small job: `scheduled-job.md` says how to get more. Never put `ADDON_KEY` in `wrangler.toml`.

1. Sign in with `wrangler login`. The deploy goes to that Cloudflare account.
2. Ask where the data must stay. The deploy creates the D1 database without a jurisdiction, and Cloudflare cannot add one later. For the EU, first run `npx wrangler d1 create <database_name> --jurisdiction eu` and write the printed ID over the placeholder in `wrangler.toml`. This covers where the database stores its data, not where the Worker runs.
3. Set each secret and service address from `.env.example` in the environment of the deploy command. The command stores them as Worker secrets.
4. Set the other variables of `.env.example` under `[vars]` in `wrangler.toml`.
5. Run `npm run deploy`.

`npm run deploy` does this:

- It refuses the placeholder `key` in the spec.
- It runs `npm run verify` and stops when that fails. `npm run deploy -- --force` deploys without it.
- With the `d1` store, the first deploy creates the D1 database and writes its ID over the placeholder in `wrangler.toml`.
- It applies a `migrations/` folder with `wrangler d1 migrations apply`. The SDK applies the `migrations` of the spec on the first request of the Worker.
- With a database store, if the Worker has no `ADDON_KEY` secret, it sets one from the environment or from new random bytes. It makes no new key for a database that has installations.
- If `PUBLIC_BASE_URL` is not set under `[vars]`, it writes the `workers.dev` URL there.
- It checks that the deployed `/manifest` answers 200 and validates. Then it prints the URL to install in Clockify.
- It never prints a secret.

Without `CLOCKIFY_PARENT_ORIGIN` under `[vars]`, the Worker runs for a developer workspace.

To try the next version before customers get it, run `npm run deploy -- --config wrangler.test.toml`. It deploys another Worker with its own database. Copy `wrangler.toml` for it, and give the copy another `name` and `database_name` and the `database_id` `00000000-0000-0000-0000-000000000000`. Remove `PUBLIC_BASE_URL`, the routes and `CLOCKIFY_PARENT_ORIGIN` from the copy.

Cloudflare limits the queries, the requests and the time of one run. `scheduled-job.md` has the numbers. The free plan allows 50 D1 queries in one run, and a job soon needs more.

## Deploy a Node project

A Node project has no deploy command.

1. Run `npm run verify`.
2. Bundle `src/index.ts` with esbuild (`--platform=node --format=esm`).
3. Start the bundle on your host with the variables above.

`docs/guides/deployment-and-operations.md` in the repository `apet97/addon-ts-sdk` has the exact commands.

## Install in Clockify

In the Developer Portal, add `${PUBLIC_BASE_URL}/manifest`. Clockify reads the manifest over public HTTPS, so give a local server a tunnel. Clockify keeps the address of the installation, and the address of `cloudflared tunnel --url` changes at each start. So for more than one session run a Node project with `npx create-clockify-addon . --tunnel <hostname>`, which needs a domain at Cloudflare. In a developer workspace, set `CLOCKIFY_PARENT_ORIGIN=https://developer.clockify.me` and `DEVELOPER_MODE=true`.

## Request limit

Clockify allows an add-on 50 requests per second in one workspace, for all isolates and processes together. The default request budget (`requestBudget`) is 40 per second:

- On D1 and PostgreSQL, the database shares the budget, so any number of Worker isolates or Node processes stay under it.
- On SQLite, the budget is per process. Run one process per database file, or set `requestBudget: { shared: true }` when several processes share it.

## Failures and keys

Without `onError`, the runtime writes each failure to stderr as one redacted line (`logAddonError`). It hides a text that has a word such as `token` or `key`, but keeps a code at the end of a text, such as `token_revoked`. To send failures elsewhere, pass `onError` to `serve` or `worker`:

```ts
import {
  formatAddonError,
  type AddonErrorReporter,
} from "@apet97/clockify-addon-sdk";

async function alert(...[error, context]: Parameters<AddonErrorReporter>) {
  const text = formatAddonError(error, context);
  console.error(text);
  const answer = await fetch(ALERT_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!answer.ok) throw new Error(`The alert got HTTP ${answer.status}.`);
}
```

`formatAddonError` hides the same texts. An alert that fails gives one line in the log. On Node, pass `onError: alert`. On Workers, pass `onError: (error, context) => waitUntil(alert(error, context))` with `waitUntil` from `cloudflare:workers`, or Cloudflare can cancel the request. Read `ALERT_URL` from the environment, as a secret. Send at most one alert for each `context.job` and hour, because a job can fail at each run. An `AddonStorageError` is a storage failure that the SDK describes, such as stored credentials that the codec cannot read.

Never replace `ADDON_KEY`: the add-on could then read no installation. To change it, start once with the new key in `ADDON_KEY_NEW` beside it. The start saves everything with the new key and says so in the log. Then put the new key in `ADDON_KEY` and remove `ADDON_KEY_NEW`. A codec of your own does this with `createRotatingClockifyTokenCodec(newCodec, oldCodec)`.
