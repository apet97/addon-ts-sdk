# Deployment and Operations

The SDK gives the runtime and the Node and Fetch adapters. Your deployment owns process startup, public HTTPS, configuration, durable state, logging, health checks, queues and incident response. A valid manifest on your machine does not prove that Clockify can reach or embed the deployed application.

Clockify calls the public origin for `GET /manifest`, component `GET` requests, and lifecycle and webhook `POST` requests. These requests can carry credentials in query values or headers. Requests arrive concurrently, and webhook deliveries can repeat. Thus production storage and leases must work across processes and regions.

## Production requirements

- Set an HTTPS `PUBLIC_BASE_URL` without credentials, and the exact `CLOCKIFY_PARENT_ORIGIN`. `resolveClockifyPublicOrigin()` takes the origin from the request only with an explicit local opt-in and only for canonical loopback hosts.
- Use `ALLOW_LOCAL_REQUEST_ORIGIN` and `ALLOW_EPHEMERAL_STORAGE` only for explicit local development.
- Use a durable encrypted installation store and a durable, transactional, owner-checked lease store.
- Keep encryption keys outside the data store. Define backup, rotation, restore and regional consistency.
- Limit the request body in one place. The Node and Fetch adapters read and limit it before dispatch (default 1 MiB). The Express adapter has no limit: it trusts `req.body` and `req.rawBody`, so set [body parsers with a limit](../../addon-sdk/docs/routing.md#request-body-limits) before the add-on handler.
- Supply your own logger, database, queue and monitoring.
- Log adapter source, method, route pathname, status, duration and a non-secret correlation ID. Never log query strings, full URLs, `auth_token`, signatures, lifecycle tokens, installation or webhook tokens or `X-Addon-Token`. Do not log bodies by default.
- Add liveness and readiness checks. Monitor sustained 401, 413, 5xx and 503 rates, storage and token-lookup failures, lease contention and loss, webhook latency and installation cleanup.

Router and adapter failures become stable responses and reach `onError`. A defined add-on without `onError` writes each failure to stderr as one redacted line. See [Handled errors](../../addon-sdk/docs/routing.md#handled-errors).

## Deploy a Workers project

A spec project on the Worker runtime has `npm run deploy` (`create-clockify-addon --deploy`). It deploys to the Cloudflare account of `wrangler login`, as the Worker named in `wrangler.toml`. Thus every deploy replaces the same Worker at the same URL.

Decide before the first deploy where the data must stay. The deploy creates the D1 database without a jurisdiction, and Cloudflare [cannot add one later](https://developers.cloudflare.com/d1/configuration/data-location/). For data that must stay in the EU, first run `npx wrangler d1 create <database_name> --jurisdiction eu` with the `database_name` of `wrangler.toml`, and write the printed ID over the placeholder there. The jurisdiction covers where the database runs and stores its data. It does not cover where the Worker runs or where its logs go.

1. It stops while a question of `addon.spec.json` has `"by": "open"`. Then it runs `npm run verify` and stops if it fails. `npm run deploy -- --force` deploys without `npm run verify` and says so.
2. On the first deploy, it finds or creates the D1 database of `wrangler.toml` and writes its ID over the placeholder. On a later one, it reads from the database which `migrations` ran, and does not deploy when the spec has other statements for one of them. With a `migrations/` folder of SQL files, it runs `wrangler d1 migrations apply <database> --remote`. The Worker applies the SDK tables and the spec's `migrations` on its first request, in step 5.
3. If the Worker has no `ADDON_KEY` secret, it sends one: `ADDON_KEY` from the environment, or 32 new random bytes. It makes no new key for a database that has installations, because the add-on could then open none of their tokens. Give it the present key, or the old name of the Worker, as the message says. The key goes to Cloudflare through a private temporary file that is then deleted. It is never printed or written to the project. A redeploy keeps the secret. For the `outside` services and `variables` of the spec, it takes each secret and address from the environment and the other variables from `[vars]` in `wrangler.toml`. If one is missing or malformed, it names it and does not deploy.
4. It bundles `src/index.ts` into `dist/deploy`, with the same build as the workflow preview, and runs `wrangler deploy`. Without `PUBLIC_BASE_URL` under `[vars]`, the first deploy learns the `workers.dev` URL, writes it there and deploys again. Without `CLOCKIFY_PARENT_ORIGIN` there, the Worker runs for a developer workspace (`https://developer.clockify.me`, `DEVELOPER_MODE=true`). For the production app, set `CLOCKIFY_PARENT_ORIGIN = "https://app.clockify.me"` under `[vars]`.
5. It requests the deployed `/manifest`. It checks for 200, a valid manifest, the project's key and the deployed URL as `baseUrl`, then prints the URL to paste into Clockify's install by URL. If the check fails, it exits with code 1.

Output from Wrangler and `npm run verify` appears only on a failure, with tokens and the key replaced. `.dev.vars` still overrides `wrangler.toml` for `npm start`.

### Try the next version first

`npm run deploy -- --config wrangler.test.toml` deploys another Worker with a database of its own, so customers keep the present version. Make the file once:

1. Copy `wrangler.toml` to `wrangler.test.toml`. Give the copy another `name` and `database_name`, and the `database_id` `00000000-0000-0000-0000-000000000000`.
2. Remove `PUBLIC_BASE_URL`, the routes and `CLOCKIFY_PARENT_ORIGIN` from it. The deploy then writes the URL of the test Worker there, and the add-on runs for a developer workspace.
3. Run the command, and install the printed URL in a developer workspace that does not have the live add-on.

The command refuses a file that has the Worker name, a database or the address of `wrangler.toml`. It gives the test Worker its own `ADDON_KEY`.

To try the migrations with the rows of your customers, fill the test database before its first deploy. In a spec with `outside`, first set `OUTSIDE_LOCAL_ORIGIN = "http://127.0.0.1:9"` under `[vars]` in `wrangler.test.toml`, so that no message goes out. The export blocks the live database while it runs. If the live database has a jurisdiction, create the test one with the same `--jurisdiction`.

```bash
npx wrangler d1 export <live database> --remote --no-data --output schema.sql
npx wrangler d1 export <live database> --remote --no-schema --output live.sql
npx wrangler d1 create <test database>
npx wrangler d1 execute <test database> --remote --file schema.sql
npx wrangler d1 execute <test database> --remote --file live.sql
ADDON_KEY="$(openssl rand -base64 32)" npm run deploy -- --config wrangler.test.toml
```

With another key, the copy opens no token and reaches no workspace. Its jobs run and fail in its log. Delete `live.sql` and the test database afterwards, because they hold the data of your customers.

### Remove a deployed add-on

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

`npm start` reads an optional `.env`. The bundle reads only the environment of its process: to use a file, start it with `node --env-file=.env dist/server.mjs`. `PORT` is a decimal integer in `0..65535`, default `8080`, and startup reports the bound port. `PORT=0` takes a free port. The add-on listens on `127.0.0.1`, for a proxy on the same machine. In a container, or behind a proxy on another machine, set `LISTEN_HOST=0.0.0.0`: a published port does not reach the loopback of the container. The Dockerfile of `--workflow preview` sets it.

Probe the running service before you install it:

```bash
curl --fail-with-body "https://<your public host>/healthz"
curl --fail-with-body "https://<your public host>/manifest"
```

- A `/define` add-on serves `GET /healthz` on Node and on Workers. It reads the installations table. It answers 200 when that works and the add-on accepts work, else 503.
- While the add-on cannot start, for example because a migration fails, a Worker answers each request with 503. A Node process ends with the error.
- On `SIGTERM` or `SIGINT`, the Node runtime stops accepting connections and jobs, and waits up to 30 seconds for those that run. Then it closes them.

## Failure behavior

| Condition                                                                | Result                                                                                                                                                                                       |
| ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Missing or invalid production `PUBLIC_BASE_URL`                          | Fails closed. It never trusts the request host.                                                                                                                                              |
| Node or Fetch request over the body limit                                | `413`. A malformed declared length gives `400`.                                                                                                                                              |
| Component or lifecycle route without parent origin or installation store | `503`, after successful verification, for a handler that you wire by hand. Without the parent origin, a generated Node project does not start and a Worker answers every request with `503`. |
| Missing expected webhook token                                           | `401` before the handler                                                                                                                                                                     |
| In-memory installation or lease store                                    | State is lost on restart, and instances cannot coordinate. Do not use it in production.                                                                                                      |
| Unexpected handler, router or adapter error                              | `500`. Report it through a redacted `onError`.                                                                                                                                               |
| A job that throws                                                        | It ends `failed` with the receipt error `The job failed.`. `onError` gets the error, the job, and the workspace.                                                                             |

## After the first release

These rules are for an add-on that is installed in workspaces with data. The queries are for SQLite and D1. On PostgreSQL, write `to_timestamp(<column> / 1000)` in place of `datetime(…)`.

### Change what is stored

- Add a migration with a new version. Never edit one that ran: the add-on then refuses to start on that database. `npm run verify` cannot see this, because it starts from an empty database. `npm run deploy` checks D1.
- Give a new column a `DEFAULT`, or allow `NULL` and fill it with an `UPDATE`.
- Start the release on a copy of the production database first, [made like a backup](#restore-a-backup). Only this proves the migrations with your rows. On Workers, use a [test deployment](#try-the-next-version-first). The jobs of that copy run too. So give it another `ADDON_KEY`, with which it opens no token and reaches no workspace, and `OUTSIDE_LOCAL_ORIGIN=http://127.0.0.1:9`, so that no message goes out.
- Keep the ID of a structured setting, and change only its name. Values saved under another ID are not read.
- Keep the `key` of the add-on. Clockify and the migrations tell add-ons apart by it.

### Go back, and two versions at once

Migrations do not go back. During a deployment, and after you go back, the old code runs on the new tables. A new column with a default does not disturb it. A renamed or dropped column gives errors in the old code at once, and so does a new job state that a job rests in: the old version then does not start.

So rename or drop in two releases. The first adds the new column and writes both. The second drops the old one, when you will not go back any more. To go back on Workers, use `wrangler rollback`. On Node, start the bundle before.

### Change the manifest

New code is active at once for everyone. Clockify takes a new manifest only when the new version of the add-on is approved and published. For an installation by link, it reads the manifest only at the installation.

Until then, an old installation runs the new code with its old scopes, events and components:

- A call that needs a new scope gets 401. A page then says that Clockify gives no access, a job fails, and the log says `The add-on lacks the scope TAG_READ`. Let the features of the last release work without the new scope.
- A new event does not arrive, and a new component does not appear. Do not make old features wait for them.
- Keep the paths of removed components and webhooks until no installation uses them.

An uninstall deletes everything that the add-on stored for the workspace, and a new installation has a new add-on ID. So do not ask customers to install again to get a new manifest, unless they can lose that data.

The same happens when an owner moves the workspace to another data region. Clockify [documents](https://clockify.me/help/getting-started/data-regions) that the transfer uninstalls all add-ons and locks the API. Clockify keeps a locked backup of the workspace for 7 days, and nothing says that it has data of add-ons. So copy what the customer needs before the move. Afterwards an admin installs the add-on again, as a new installation with another `backendUrl`. Nobody has measured which lifecycle calls the add-on gets during a transfer.

### Restore a backup

Make backups with the tool of the database: `pg_dump` for PostgreSQL, `.backup` for SQLite. Never copy `addon.sqlite` while the add-on runs: new rows are first in `addon.sqlite-wal`, so the copy lacks them and can even be empty. D1 has [Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/).

```bash
sqlite3 addon.sqlite ".backup backup.sqlite"
```

A backup needs the `ADDON_KEY` of its time. Stop the add-on, keep a copy of the present database, restore and start. With SQLite, move the present files away together. After a crash, `addon.sqlite-wal` stays, and SQLite would write its rows into the backup or break it:

```bash
mkdir present && mv addon.sqlite* present/ && cp backup.sqlite addon.sqlite
```

Then correct what happened after the backup:

- **Installed since then:** the add-on does not know these workspaces, so their pages and webhooks are refused. Copy their rows from the present database if you can read it. Else an admin must uninstall and install again.
- **Uninstalled since then:** these are back, with a token that Clockify revoked, so their jobs fail with 401 in the log. Remove each as in [Answer a customer about data](#answer-a-customer-about-data).
- **Sent since then:** a job runs again for the time after the backup, and `ctx.deliver` sends its messages again. Before you start, copy the rows of `clockify_addon_deliveries` from the present database, for the installations that the backup has. Then nothing goes out twice. Without them, only a receiver that checks the `idempotency-key` drops a repeat.
- **Webhooks since then:** Clockify does not send them again. Let a job read the period from Clockify.

### Find why something did not happen

The log line of a failure names the job and the workspace. On Workers, `[observability]` with `enabled = true` in `wrangler.toml` keeps the log. New projects have it. Add it to an older one, or the log is gone when nobody watches it. Cloudflare keeps it for at most 7 days. The database tells the rest:

```sql
-- Was the add-on installed and active?
SELECT status, datetime(installed_at / 1000, 'unixepoch') FROM clockify_installations WHERE workspace_id = ?;
-- Did the job run, and how did it end? A scheduled job keeps its receipts for 7 days.
-- Those of a job that a button starts stay until the uninstall, unless each start names the same subjectId.
SELECT datetime(r.started_at / 1000, 'unixepoch'), r.kind, r.status FROM clockify_job_receipts r
  JOIN clockify_job_subjects s ON s.id = r.subject_id WHERE s.workspace_id = ? ORDER BY r.started_at;
-- Which webhooks failed and did not succeed later?
SELECT datetime(failed_at / 1000, 'unixepoch'), event, attempts, error FROM clockify_addon_webhook_failures WHERE workspace_id = ?;
-- What went to other services?
SELECT datetime(updated_at / 1000, 'unixepoch'), service, message_id, state, reason FROM clockify_addon_deliveries WHERE workspace_id = ?;
```

A job that fails each time tells nobody but the log. In `src/index.ts`, pass an `onError` that alerts you. This one posts to an address in `ALERT_URL`, at most once an hour for each job. Keep that address secret like a password. On Node:

```ts
import {
  formatAddonError,
  type AddonErrorReporter,
} from "@apet97/clockify-addon-sdk";
import { serve } from "@apet97/clockify-addon-sdk/runtime/node";
import { addon } from "./generated/addon.js";
import { tokenCodec } from "./generated/codec.js";

const alerted = new Map<string, number>();
async function alert(...[error, context]: Parameters<AddonErrorReporter>) {
  const text = formatAddonError(error, context);
  console.error(text);
  const about = context.job ?? context.source;
  if (Date.now() - (alerted.get(about) ?? 0) < 3_600_000) return;
  alerted.set(about, Date.now());
  const answer = await fetch(String(process.env.ALERT_URL), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!answer.ok) throw new Error(`The alert got HTTP ${answer.status}.`);
}
await serve(addon, {
  codec: () => tokenCodec(process.env.ADDON_KEY),
  onError: alert,
});
```

An alert that fails gives one line in the log, and the add-on goes on. Each process and each Worker isolate counts its own hour. On Workers, store the address with `npx wrangler secret put ALERT_URL` and read it with `Reflect.get(env, "ALERT_URL")`. Cloudflare can cancel a request that nothing waits for, so give the alert to `waitUntil`:

```ts
import { env, waitUntil } from "cloudflare:workers";

export default worker(addon, {
  codec: () => tokenCodec(Reflect.get(env, "ADDON_KEY")),
  onError: (error, context) => waitUntil(alert(error, context)),
});
```

### Run failed webhooks again

Clockify documents its last repeat about 73 hours after the event. A handler that stays broken for longer leaves its deliveries in the database. The add-on deletes one 30 days after its first failure, at its next start or when another webhook fails. List the installations that have some:

```sql
SELECT workspace_id, addon_id, COUNT(*) FROM clockify_addon_webhook_failures GROUP BY workspace_id, addon_id;
```

Release the repaired handler with these temporary lines in `src/index.ts`, with one entry for each installation of the list. On Node, in place of the `serve` line:

```ts
const failed = [{ workspaceId: "<workspace_id>", addonId: "<addon_id>" }];
const { addon: app } = await serve(addon, {
  codec: () => tokenCodec(process.env.ADDON_KEY),
});
for (const installation of failed)
  console.log(await app.replayWebhooks(installation));
```

On Workers, in place of the `export default` line. The next run of the cron trigger does the work:

```ts
const failed = [{ workspaceId: "<workspace_id>", addonId: "<addon_id>" }];
const app = worker(addon, {
  codec: () => tokenCodec(Reflect.get(env, "ADDON_KEY")),
});
export default {
  fetch: app.fetch,
  async scheduled(
    ...[event, bindings, context]: Parameters<typeof app.scheduled>
  ) {
    await app.scheduled(event, bindings, context);
    const instance = await app.instance(bindings);
    const waitUntil = (task: Promise<unknown>) => context?.waitUntil(task);
    for (const installation of failed)
      await instance.replayWebhooks(installation, { waitUntil });
  },
};
```

A delivery leaves the list when its handler answers 2xx. A run that meets the query limit of D1 leaves the rest for the next run. Remove the lines when the list is empty.

### An outside service has a new secret

Set the new value and start again. On Workers, run `npm run deploy` with it in the environment. Messages that wait then go out. The add-on stops sending a message about 33 hours after the first refusal, and `onError` hears of it. Release those that stopped:

```sql
UPDATE clockify_addon_deliveries SET sends = 0, due_at = 0
  WHERE service = 'chat' AND state = 'waiting' AND due_at IS NULL AND may_have_arrived = 0;
```

They go out when the job calls `ctx.deliver` for them again.

To change `ADDON_KEY`, follow [Encryption](installation-and-storage.md#encryption).

### Move from SQLite to another database

Never start customers on an empty database: the add-on then knows no installation, and all must install again. Keep `ADDON_KEY` and the public URL, and stop the old add-on before you copy.

**To PostgreSQL:** change `store` and the statements of `migrations` that PostgreSQL does not take, and regenerate. Start the new version once on the empty database, so that it makes the tables, and stop it. Run this script, then start:

```js
// node move.mjs addon.sqlite postgres://user@host/database
import { DatabaseSync } from "node:sqlite";
import pg from "pg";
const [file, url] = process.argv.slice(2);
const from = new DatabaseSync(file, { readOnly: true });
const to = new pg.Client({ connectionString: url });
await to.connect();
const id = (name) => `"${name}"`;
// The first start made these two in the new database, for its own statements.
let tables = from
  .prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
  )
  .all()
  .map(({ name }) => name)
  .filter((name) => !name.startsWith("clockify_migration"));
await to.query("BEGIN");
while (tables.length) {
  // A table goes after the tables that its foreign keys name.
  const next = tables.find((name) =>
    from
      .prepare('SELECT "table" AS parent FROM pragma_foreign_key_list(?)')
      .all(name)
      .every(({ parent }) => parent === name || !tables.includes(parent)),
  );
  const rows = from.prepare(`SELECT * FROM ${id(next)}`).all();
  for (const row of rows) {
    const columns = Object.keys(row);
    await to.query(
      `INSERT INTO ${id(next)} (${columns.map(id)}) VALUES (${columns.map((_, i) => `$${i + 1}`)})`,
      Object.values(row),
    );
  }
  console.log(next, rows.length);
  tables = tables.filter((name) => name !== next);
}
await to.query("COMMIT");
await to.end();
```

A column that counts by itself needs its next number set with `setval` afterwards.

**To D1:** change `runtime` and `store`, and regenerate. Fill the empty D1 database before the first deploy, and give the deploy your `ADDON_KEY`:

```bash
sqlite3 addon.sqlite '.schema --nosys' > dump.sql   # the tables and indexes first, for the foreign keys
sqlite3 addon.sqlite '.dump --data-only --newlines' |
  grep -vxE 'PRAGMA foreign_keys=OFF;|BEGIN TRANSACTION;|COMMIT;' >> dump.sql
wrangler d1 create <database>            # write its ID to wrangler.toml
wrangler d1 execute <database> --remote --file dump.sql
ADDON_KEY=<the present key> npm run deploy
```

### Answer a customer about data

**"Delete our data":** an uninstall deletes all rows of the workspace. When the customer cannot uninstall, stop the add-on, run this statement and start it. The start deletes the other rows:

```sql
DELETE FROM clockify_installations WHERE workspace_id = ? AND addon_id = ?;
```

Backups and logs keep their copies until you delete them. On D1, [Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/) is always on and can restore deleted rows for 7 days on the free plan and 30 days on the paid plan. So tell the customer that date. Data that the add-on wrote to Clockify or sent to another service stays there.

**"What do you store about us?":** `AddonInstance.residualData({ workspaceId, addonId })` counts the rows of the workspace in each table. The kit stores the installation with its encrypted tokens, the saved settings, `ctx.storage` and `ctx.secrets` (`clockify_addon_data`), the data, results, refused rows and progress messages of jobs (`clockify_job_subjects`, `clockify_job_receipts`, `clockify_job_rows`, `clockify_addon_job_progress`), failed webhooks with their content (`clockify_addon_webhook_failures`), which the add-on deletes 30 days after the failure, at its next start or when another webhook fails, and messages to other services (`clockify_addon_deliveries`). Add your own tables, and select each by `workspace_id`.

**"What do you store about this person?":** these statements find the person in the tables of the kit. The first `?` is the workspace ID and the second is `%<user ID>%`. Run them again with the name and the email address, because some values have no ID. D1 takes at most 50 bytes in a pattern, so search for a part of a longer text. On PostgreSQL, write `ILIKE`, because `LIKE` finds no other capital letters there. Add your own tables.

```sql
-- The person who installed the add-on
SELECT addon_id, installed_at FROM clockify_installations WHERE workspace_id = ? AND as_user LIKE ?;
-- ctx.storage, and the names of ctx.secrets. The value of a secret is encrypted.
SELECT collection, item_key, value_json FROM clockify_addon_data WHERE workspace_id = ? AND item_key || ' ' || value_json LIKE ?;
SELECT data_json FROM clockify_settings WHERE workspace_id = ? AND data_json LIKE ?;
SELECT event, failed_at, payload_json FROM clockify_addon_webhook_failures WHERE workspace_id = ? AND payload_json LIKE ?;
SELECT service, message_id, body, reason FROM clockify_addon_deliveries WHERE workspace_id = ? AND message_id || ' ' || COALESCE(body, '') || ' ' || COALESCE(reason, '') LIKE ?;
SELECT id, data_json FROM clockify_job_subjects WHERE workspace_id = ? AND id || ' ' || data_json LIKE ?;
SELECT kind, started_at, result_json FROM clockify_job_receipts WHERE workspace_id = ? AND result_json LIKE ?;
SELECT row_key, reason FROM clockify_job_rows WHERE workspace_id = ? AND row_key || ' ' || COALESCE(reason, '') LIKE ?;
SELECT subject_id, message FROM clockify_addon_job_progress WHERE workspace_id = ? AND message LIKE ?;
```

**"Delete this person":** do not delete the rows that you found. One value can hold several people, such as the lines of a week, so let the code of the add-on change it. A projection copies the entries of the person again while Clockify has them.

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
