# Getting Started

## Prerequisites

You need Node 24.15 or later to build an add-on: this repository, the creator and every generated project use it. The published packages also run in an application on Node 22.13 or later.

You also need npm, a Clockify developer workspace and a public HTTPS URL.

> Clockify reads your manifest over public HTTPS. It cannot reach `localhost`. During
> development, expose your local server with a tunnel: `npx ngrok http 8080` or
> `npx cloudflared tunnel --url http://localhost:8080`. Before you install the add-on, set
> `PUBLIC_BASE_URL` to the tunnel URL.

## Create a project

This command creates the default Node project with component, lifecycle and webhook routes. Set
`--key` to the key of your add-on in the Developer Portal. The examples use `team-time`:

```bash quick-start=node
npm create clockify-addon@latest my-addon -- --key team-time
cd my-addon
```

> Until version 1.4 is on npm, `npm create` fetches 1.3.1, which has no `--key`. Set up a source
> checkout as the [README](../README.md#build-your-first-add-on) shows. Then run
> `npm run local:new -- ../my-addon --key team-time` and skip `npm install` in the project.

Put the creator options after the npm `--` separator. Both `--option value` and `--option=value` work:

```bash quick-start=worker
npm create clockify-addon@latest my-addon -- --runtime worker --features minimal --key team-time
```

| Option | Values | Default | Result |
| --- | --- | --- | --- |
| `--runtime` | `node` or `worker` | `node` | A Node HTTP or a Fetch/Worker bootstrap |
| `--features` | `all` or `minimal` | `all` | Lifecycle and webhook routes, or the component only |

The default schema is 1.5. For a later builder family, pass `--schema-version 1.5.1` or
`--schema-version 1.6`. `--key` and `--name` set the manifest identity. `--plan` sets the minimum
workspace subscription. See the [creator options](../create-clockify-addon/README.md#cli-options).

## Generated files

| File | Contents |
| --- | --- |
| `src/addon.ts` | The shared `createAddon` function. It builds the manifest and registers the component and the selected lifecycle and webhook routes. |
| `src/index.ts` | The runtime entry point. It starts the Node HTTP server or exports the Fetch/Worker handler. |
| `.env.example` | The public origin, the iframe parent origin and the local-development switches. |
| `package.json` | The SDK dependency and the runtime `start` command. |

## Configure it

For local Node development, copy the example file:

```bash quick-start=node
cp .env.example .env
```

Set these values in `.env`. If the host sets the environment variables, you do not need the file.
Set the manifest key with `--key`, or change it in `src/addon.ts`.

| Variable | Meaning |
| --- | --- |
| `PUBLIC_BASE_URL` | The public HTTPS origin. The manifest and the browser security helpers use it. |
| `CLOCKIFY_PARENT_ORIGIN` | The exact Clockify origin that embeds the component: `https://developer.clockify.me` in a developer workspace, `https://app.clockify.me` in production. |
| `ALLOW_LOCAL_REQUEST_ORIGIN` | Lets local Fetch/Worker development take a canonical loopback origin from the request. It does not relax the production HTTPS requirement. |
| `ALLOW_EPHEMERAL_STORAGE` | Turns on the generated in-memory installation store. Local development only. Keep it off in production. |

For a real all-features installation, pass these dependencies to the generated `createAddon(env, deps)`
or to the runtime entry points:

- a durable encrypted `installationStore`
- an `idempotencyStore` that implements `claimState`
- an `onWebhook` handler
- `onDeleted`, if uninstall must clean up other application data

For a local-only install, `ALLOW_EPHEMERAL_STORAGE=true` keeps records and leases in memory.

For local Worker development, put the variables in `.dev.vars`. The generated `.gitignore` keeps
local environment files, dependencies and Wrangler state out of version control.

## Run it

For the Node project:

```bash quick-start=node
npm install
npm start
```

`PORT` must be a decimal integer in `0..65535`. The default is `8080`. With `PORT=0`, the OS
assigns a free port. Use the port that startup prints.

In a second terminal, request `GET /manifest`:

```bash quick-start=node
curl http://localhost:8080/manifest
```

The response is the generated manifest, with the selected schema version, the public base URL and
the registered descriptors.

In a Worker project, `npm start` runs `wrangler dev`. See the
[creator package reference](../create-clockify-addon/README.md) for all commands and options.

## Install it in Clockify

1. Expose the application over HTTPS. In development, start a tunnel: `npx ngrok http 8080` or
   `npx cloudflared tunnel --url http://localhost:8080`.
2. Set `PUBLIC_BASE_URL` to the public origin.
3. Confirm that the manifest is reachable. The call must return `200` and the manifest:

   ```bash
   curl $PUBLIC_BASE_URL/manifest
   ```

4. Add `${PUBLIC_BASE_URL}/manifest` in the Clockify developer workspace.

Clockify reads the manifest. For the default all-features project, it then sends `INSTALLED`.
Verify that request, and store its installation and webhook credentials on the server, before you
return success.

## Verify the first component

Clockify shows the `/component` route in an iframe and adds a signed `auth_token` query value. The
generated route calls `withClockifyVerifiedComponentRequest` to verify it before it returns
iframe-safe HTML. Keep the token out of logs, browser storage and links that the application makes.
Keep `CLOCKIFY_PARENT_ORIGIN` exact.

## Continue

- [The lifecycle and who owns what](how-an-addon-works.md)
- [Build and register the manifest](guides/manifest-and-registration.md)
- [Store installation state](guides/installation-and-storage.md)
- [Serve a verified component UI](guides/components-and-ui.md)
- [Verify and deduplicate webhooks](guides/webhooks-and-idempotency.md)
- [Call Clockify from the server](guides/calling-clockify.md)
- [Deploy and operate the add-on](guides/deployment-and-operations.md)
- [Troubleshoot by boundary](guides/troubleshooting.md)
- [Documentation index](README.md)
- [SDK package reference](../addon-sdk/README.md)
- [Creator package reference](../create-clockify-addon/README.md)
