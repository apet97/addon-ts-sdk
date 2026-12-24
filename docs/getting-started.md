# Getting Started

## Prerequisites

You need Node 24.15 or later to build an add-on: this repository, the creator and every generated project use it. The published packages also run in an application on Node 22.13 or later.

You also need npm, a Clockify developer workspace and a public HTTPS URL.

## Create a project

The command creates a working add-on: a page with the hours of a team. Set `--key` to the key of your add-on in the Developer Portal. The examples use `team-time`.

Version 2 is not on npm yet, so set up a source checkout as the [README](../README.md#build-your-first-add-on) shows, and run this in it:

```bash
npm run local:new -- ../my-addon --shape team-report --request "Show the hours of the team" --key team-time
cd ../my-addon
```

Its `node_modules` links to the checkout, so skip `npm install`. From npm, when it has version 2:

```bash quick-start=node
npx -p create-clockify-addon@2 -p @apet97/clockify-addon-sdk -p @apet97/clockify115-sdk create-clockify-addon ./my-addon --shape team-report --request "Show the hours of the team" --key team-time
cd my-addon
npm install
```

`team-report` is one of five [shapes](../create-clockify-addon/README.md#start-from-a-shape), and the page there says when to take each one. For every other request, follow the [quick start](quick-start.md), which begins with a starter spec. A directory without `--shape`, `--request` or `--spec` makes nothing.

### Cloudflare Workers

The shapes run on Node. The runtime and the storage stand in `addon.spec.json`, so a Worker project starts from a spec. Save this as `addon.spec.json` next to the checkout, and run `npm run local:new -- ../my-worker --spec ../addon.spec.json` in it:

```json quick-start=worker:addon.spec.json
{
  "specVersion": 2,
  "key": "team-time",
  "name": "Team time",
  "runtime": "worker",
  "store": "d1",
  "components": { "home": { "type": "sidebar", "uses": ["workspaces.get"] } }
}
```

From npm, when it has version 2:

```bash quick-start=worker
npx -p create-clockify-addon@2 -p @apet97/clockify-addon-sdk -p @apet97/clockify115-sdk create-clockify-addon ./my-worker --spec ./addon.spec.json
```

The manifest schema (`schemaVersion`) and the minimum plan (`minimalSubscriptionPlan`) stand there too. The [spec reference](../create-clockify-addon/skill/references/spec.md) lists every field.

## Generated files

| File                     | Contents                                                                                                                    |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| `addon.spec.json`        | Who sees the add-on, which events it takes, what it stores and which Clockify operations each handler calls. Edit it first. |
| `src/handlers/`          | One file for each page, view, action, webhook and job. You write these.                                                     |
| `src/generated/`         | The manifest, the routes and the types that follow from the spec. `npm run regenerate` writes them. Do not edit them.       |
| `src/index.ts`           | The runtime entry point. It starts the Node HTTP server or exports the Worker.                                              |
| `workflow/invariants.ts` | The rules of the add-on, for a project from a shape or a request.                                                           |
| `tests/`                 | A signed offline test and the tests of the routes.                                                                          |

`npm run verify` checks the types, the spec, the scopes, the tests, the lint rules and the format. It needs no Clockify account.

## Configure it

For local Node development, put these in `.env`. For local Worker development, put them in `.dev.vars`. Fill in `ADDON_KEY`. You need no file if the host sets the variables.

```ini quick-start=node:.env
PUBLIC_BASE_URL=https://your-addon.example
CLOCKIFY_PARENT_ORIGIN=https://developer.clockify.me
DEVELOPER_MODE=true
DATABASE_PATH=team-time.sqlite
ADDON_KEY=
```

| Variable                     | Meaning                                                                                                                                                 |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PUBLIC_BASE_URL`            | The public HTTPS origin, without a path. The manifest and the browser security helpers use it.                                                          |
| `CLOCKIFY_PARENT_ORIGIN`     | The exact Clockify origin that embeds the component: `https://developer.clockify.me` in a developer workspace, `https://app.clockify.me` in production. |
| `DEVELOPER_MODE`             | `true` in a developer workspace, and only there.                                                                                                        |
| `ADDON_KEY`                  | 32 random bytes in base64, for example from `openssl rand -base64 32`. It encrypts the stored tokens, so keep it secret and keep the same one.          |
| `DATABASE_PATH`              | The SQLite file. A Worker project has a D1 database instead, and `npm start` makes a local one.                                                         |
| `ALLOW_LOCAL_REQUEST_ORIGIN` | Lets local Worker development take a canonical loopback origin from the request. Production still requires HTTPS.                                       |
| `ALLOW_EPHEMERAL_STORAGE`    | `true` keeps the data in memory when no database is set. Local development only. Keep it off in production.                                             |

The SDK stores each installation with encrypted tokens, checks the token of each webhook and removes the data at uninstall. You write none of that.

## Run it

```bash quick-start=node
npm start
```

`PORT` must be a decimal integer in `0..65535`. The default is `8080`. With `PORT=0`, the OS assigns a free port. The add-on listens on `127.0.0.1`. In a container, set `LISTEN_HOST=0.0.0.0`.

In a second terminal, request `GET /manifest`:

```bash quick-start=node
curl http://localhost:8080/manifest
```

The response is the manifest with the schema version, the public base URL and the pages, webhooks and lifecycle routes of the spec. In a Worker project, `npm start` runs `wrangler dev` on port 8787. The checkout has no wrangler: run `npx wrangler@4 dev` there.

`npm run studio` shows the add-on without Clockify: it installs it in an emulated workspace and opens each page.

## Install it in Clockify

Clockify reads the manifest over public HTTPS. It cannot reach `localhost`.

1. Expose the application over HTTPS. In development, start a tunnel: `npx ngrok http 8080` or `npx cloudflared tunnel --url http://localhost:8080`. The address of `cloudflared tunnel --url` changes at each start, and Clockify keeps the old one until you uninstall the add-on, which deletes its data, and install it again. For more than one session, use a fixed address: `npx create-clockify-addon . --tunnel <hostname>` for a Node project ([it needs a domain at Cloudflare](guides/local-host.md#real-webhooks-through-a-cloudflare-tunnel)), or `npm run deploy` for a Worker project.
2. Set `PUBLIC_BASE_URL` to the public origin.
3. Start the add-on again and confirm that the manifest is reachable. The call must return `200` and the manifest:

   ```bash
   curl https://<your public host>/manifest
   ```

4. Add `${PUBLIC_BASE_URL}/manifest` in the Clockify developer workspace.

Clockify reads the manifest and then sends `INSTALLED`. The SDK verifies that request and stores the installation and its webhook credentials before it answers.

## Verify the first page

Open the page of the add-on in the sidebar of Clockify. Clockify shows it in an iframe and adds a signed `auth_token` query value. The SDK verifies it before your handler runs. Keep the token out of logs, browser storage and links. Keep `CLOCKIFY_PARENT_ORIGIN` exact.

## Continue

- [The lifecycle and who owns what](how-an-addon-works.md)
- [Manifest and registration](guides/manifest-and-registration.md)
- [Installation and storage](guides/installation-and-storage.md)
- [Components and UI](guides/components-and-ui.md)
- [Webhooks and idempotency](guides/webhooks-and-idempotency.md)
- [Calling Clockify](guides/calling-clockify.md)
- [Deployment and operations](guides/deployment-and-operations.md)
- [Troubleshooting](guides/troubleshooting.md)
- [All documentation](README.md)
