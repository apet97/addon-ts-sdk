# Getting Started

## Prerequisites

You need Node 22.13.0 or newer, npm, a Clockify developer workspace, and a public HTTPS URL before
installing the add-on in Clockify.

> Clockify fetches your manifest over public HTTPS — it cannot reach `localhost`. During
> development, expose your local server with a tunnel: `npx ngrok http 8080` or
> `npx cloudflared tunnel --url http://localhost:8080`. Set `PUBLIC_BASE_URL` to the printed tunnel
> URL before you install the add-on.

## Create a project

Create the default Node project with component, lifecycle, and webhook routes. Give the key of your
add-on in the Developer Portal with `--key`. The examples use `team-time`:

```bash quick-start=node
npm create clockify-addon@latest my-addon -- --key team-time
cd my-addon
```

The creator accepts both separated and equals forms for its options. Pass options after npm's `--`
separator:

```bash quick-start=worker
npm create clockify-addon@latest my-addon -- --runtime worker --features minimal --key team-time
```

| Option       | Values             | Default | Result                                                        |
| ------------ | ------------------ | ------- | ------------------------------------------------------------- |
| `--runtime`  | `node` or `worker` | `node`  | Generates a Node HTTP or Fetch/Worker bootstrap               |
| `--features` | `all` or `minimal` | `all`   | Includes lifecycle and webhook routes, or the component alone |

The schema defaults to 1.5. Pass `--schema-version 1.5.1` or `--schema-version 1.6` to select a later
builder family. Set the manifest identity with `--key` and `--name` and the minimum workspace
subscription with `--plan`. See the [creator options](../create-clockify-addon/README.md#cli-options).

## Understand the generated files

- `src/addon.ts` defines the shared `createAddon` function, builds the selected manifest, and
  registers the component plus the selected lifecycle and webhook routes.
- `src/index.ts` is the runtime entry point. It starts the Node HTTP server or exports the
  Fetch/Worker handler.
- `.env.example` lists the public origin, iframe parent origin, and explicit local-development
  switches.
- `package.json` contains the SDK dependency and the runtime-specific `start` command.

## Configure it

For local Node development, make one copy before editing your configuration:

```bash quick-start=node
cp .env.example .env
```

Edit `.env` with the values below. The file is optional when the host supplies the environment
variables directly. Set the manifest key when creating the project or edit it in `src/addon.ts`.

- `PUBLIC_BASE_URL`: the public HTTPS origin used by the manifest and browser security helpers.
- `CLOCKIFY_PARENT_ORIGIN`: the exact Clockify origin that embeds the component. Use
  `https://developer.clockify.me` in a developer workspace or `https://app.clockify.me` in the
  production app.
- `ALLOW_LOCAL_REQUEST_ORIGIN`: permits a request-derived canonical loopback origin only during
  explicit local Fetch/Worker development. It does not relax the production HTTPS requirement.
- `ALLOW_EPHEMERAL_STORAGE`: enables the generated in-memory installation store for local
  development only. Keep it disabled in production.

For a real all-features installation, inject a durable encrypted `installationStore`, an
`idempotencyStore` implementing `claimState`, and an `onWebhook` handler through the generated
`createAddon(env, deps)`. The runtime entry points accept these same dependencies. Set
`onDeleted` when uninstalling must clean up other application data. For a local-only install,
`ALLOW_EPHEMERAL_STORAGE=true` enables in-memory records and leases.

For local Worker development, put the variables in `.dev.vars`. The generated `.gitignore`
keeps local environment files, dependencies, and Wrangler state out of version control.

## Run it

For the Node project:

```bash quick-start=node
npm install
npm start
```

The Node bootstrap validates `PORT` as a decimal integer in `0..65535` and defaults to `8080`.
Set `PORT=0` for an OS-assigned ephemeral port and use the port printed at startup in the probe below.

In a second terminal, probe the running server:

```bash quick-start=node
curl http://localhost:8080/manifest
```

The concrete URL above exercises the `GET /manifest` route. The response should be the generated
manifest with the selected schema version, configured public base URL, and registered descriptors.

Worker projects use the generated `npm start` command, which runs `wrangler dev`. See
the [creator package reference](../create-clockify-addon/README.md) for the current command and
option details.

## Install it in Clockify

Expose the running application through HTTPS — in development, start a tunnel
(`npx ngrok http 8080` or `npx cloudflared tunnel --url http://localhost:8080`) — set
`PUBLIC_BASE_URL` to that public origin, and confirm the manifest is reachable before you install:

```bash
curl $PUBLIC_BASE_URL/manifest
```

That call must return `200` with the generated manifest body. Then add `${PUBLIC_BASE_URL}/manifest`
in the Clockify developer workspace. Clockify reads the manifest and, for the default all-features
project, sends the declared `INSTALLED` lifecycle callback. Verify that request and persist its
installation and webhook credentials server-side before returning success.

## Verify the first component

Clockify renders the declared `/component` route in a Clockify-hosted iframe and supplies a signed
`auth_token` query value. The generated route uses `withClockifyVerifiedComponentRequest` to verify
that value before returning iframe-safe HTML. Keep the token out of logs, browser storage, and
application-generated links, and keep `CLOCKIFY_PARENT_ORIGIN` exact.

## Continue

- [Understand the complete lifecycle and responsibility model](how-an-addon-works.md)
- [Build and register the manifest](guides/manifest-and-registration.md)
- [Persist installation state safely](guides/installation-and-storage.md)
- [Serve a verified component UI](guides/components-and-ui.md)
- [Verify and deduplicate webhooks](guides/webhooks-and-idempotency.md)
- [Call Clockify from the server](guides/calling-clockify.md)
- [Deploy and operate the add-on](guides/deployment-and-operations.md)
- [Troubleshoot by boundary](guides/troubleshooting.md)
- [Browse the documentation index](README.md)
- [Use the SDK package reference](../addon-sdk/README.md)
- [Review the creator package reference](../create-clockify-addon/README.md)
