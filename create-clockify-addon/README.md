# create-clockify-addon

Scaffold a fail-closed Node or Fetch/Worker Clockify add-on project using
`@apet97/clockify-addon-sdk`.

## Quick start

Create the default Node project with a component, lifecycle routes, and a webhook route:

```bash
npm create clockify-addon@latest ./my-addon
cd ./my-addon
npm install
# Configure PUBLIC_BASE_URL and CLOCKIFY_PARENT_ORIGIN as described below, then start.
npm start
```

The default is `--runtime node --features all`.

## CLI options

Pass creator options after npm's `--` separator. Separated values work:

```bash
npm create clockify-addon@latest ./my-addon -- --runtime node --features all
```

Equals forms work too:

```bash
npm create clockify-addon@latest ./my-addon -- --runtime=worker --features=minimal
```

| Runtime  | Features  | Generated project                                                            |
| -------- | --------- | ---------------------------------------------------------------------------- |
| `node`   | `all`     | Node HTTP bootstrap, component, `INSTALLED`/`DELETED`, and webhook routes    |
| `node`   | `minimal` | Node HTTP bootstrap, component, and readiness route                          |
| `worker` | `all`     | Fetch/Worker bootstrap, component, `INSTALLED`/`DELETED`, and webhook routes |
| `worker` | `minimal` | Fetch/Worker bootstrap and component route only                              |

Set `--schema-version` to `1.5` (default), `1.5.1`, or `1.6`. Use `--key` for the unique
manifest key, `--name` for its display name, and `--plan` for the minimum subscription plan. The CLI accepts `FREE`, `BASIC`
(default), `STANDARD`, `PRO`, or `ENTERPRISE`, case-insensitively. Keys are 2–50 characters
and display names are 1–50 characters. Both must contain a non-whitespace character.

Run `npm create clockify-addon@latest -- --help` for the complete usage. Unknown flags, missing or
unsupported option values, and missing or extra target directories exit non-zero and print usage.
The creator also refuses to overwrite a non-empty target directory.

## Generated project

Every variant contains:

```text
my-addon/
├── .gitignore
├── .env.example
├── README.md
├── package.json
├── tsconfig.json
├── wrangler.toml   (worker runtime only)
└── src/
    ├── addon.ts
    └── index.ts
```

- `src/addon.ts` builds the manifest for the selected schema and registers the routes shared by both runtimes.
- `src/index.ts` starts the Node HTTP server or exports the Fetch/Worker handler.
- `wrangler.toml` (worker runtime only) sets `main`, `compatibility_date`, and the project name so
  `npm start` (`wrangler dev`) and `wrangler deploy` work without extra flags.
- `package.json` installs the published SDK and provides `typecheck` and `start` scripts.
- The generated README explains the selected runtime, request flow, and production checklist.

## Configuration

For local Node development, copy `.env.example` to `.env` once, then edit the copy. The host
can also supply the variables directly. The generated `.gitignore` excludes local environment
files. Configure the manifest key with `--key` or edit `src/addon.ts`.

| Variable                     | Purpose                                                                                 |
| ---------------------------- | --------------------------------------------------------------------------------------- |
| `PUBLIC_BASE_URL`            | Public HTTPS origin used in the generated manifest                                      |
| `CLOCKIFY_PARENT_ORIGIN`     | Exact Clockify origin that embeds the component; no wildcard or path                    |
| `ALLOW_LOCAL_REQUEST_ORIGIN` | Allows request-derived canonical loopback origins for explicit local Worker development |
| `ALLOW_EPHEMERAL_STORAGE`    | Enables the generated in-memory all-features store for local development only           |

Use `https://developer.clockify.me` as the parent origin for a developer workspace and
`https://app.clockify.me` for the production Clockify app.

## Runtime commands

After installing dependencies and supplying the environment:

- Node projects run `npm start`, which executes `tsx src/index.ts` and listens on `PORT` or `8080`.
  `PORT` must be a decimal integer from `0` through `65535`; `0` asks the OS for an available port.
- Worker projects run `npm start`, which executes `wrangler dev` using the generated `wrangler.toml`.
  Put local Worker bindings in `.dev.vars`.

Node also serves `GET /healthz` and drains active connections for up to ten seconds on
`SIGTERM` or `SIGINT`. Request `GET /manifest` at the local URL printed by the runtime before configuring Clockify.

## Programmatic usage

The ESM-only package also exposes a typed programmatic API for tooling:

```bash
npm install create-clockify-addon
```

```ts
import { scaffoldClockifyAddon } from "create-clockify-addon";

await scaffoldClockifyAddon({
  directory: "./my-addon",
  runtime: "worker",
  features: "minimal",
  schemaVersion: "1.5.1",
  key: "team-time",
  name: "Team Time",
  plan: "BASIC",
});
```

`CreateClockifyAddonOptions` describes these inputs. `ScaffoldClockifyAddonOptions` is a type
alias for the same shape. Use uppercase plan values in programmatic calls.

Importing `create-clockify-addon` does not run the CLI or touch the file system. Files are created
only when `scaffoldClockifyAddon()` is called. The optional `sdkSpec` field lets repository tooling
substitute a packed SDK; normal generated projects use `^1.3.1`.

## Before production

The generated factory accepts `createAddon(environment, dependencies?, requestUrl?)`. To
supply dependencies at startup, use `startNodeAddon(environment, dependencies)` on Node or
`createWorker(dependencies)` on Workers. A test can inject a `signatureParser` for its test
keys. Node also accepts an optional `readinessCheck`.

For an all-features deployment, supply:

- `installationStore` backed by durable encrypted storage. The installed handler saves the
  credential, webhook tokens, payload `apiUrl`, and signed `backendUrl` together.
- `idempotencyStore` with an atomic `claimState` operation and owner-checked completion and release.
- `onWebhook(payload, claims)` to finish or durably enqueue work within the 30-second lease.
  A completed duplicate gets 204. A duplicate with work still in progress gets 503.
- Optional `onDeleted(payload, claims)` for repeatable cleanup after the installation row is deleted.

Keep `ALLOW_EPHEMERAL_STORAGE=false` in production. Set it to `true` only for local
development where restarting the process or Worker isolate can discard the records and leases.

Minimal projects do not generate lifecycle or webhook routes. Follow the same storage and
idempotency requirements if you add those routes later.

## Builder guides

The repository guides own the complete installation, UI, lifecycle, webhook, and deployment flow:

- [Getting started](https://github.com/apet97/addon-ts-sdk/blob/main/docs/getting-started.md)
- [How a Clockify add-on works](https://github.com/apet97/addon-ts-sdk/blob/main/docs/how-an-addon-works.md)
- [Installation and storage](https://github.com/apet97/addon-ts-sdk/blob/main/docs/guides/installation-and-storage.md)
- [Components and UI](https://github.com/apet97/addon-ts-sdk/blob/main/docs/guides/components-and-ui.md)
- [Webhooks and idempotency](https://github.com/apet97/addon-ts-sdk/blob/main/docs/guides/webhooks-and-idempotency.md)
- [Deployment and operations](https://github.com/apet97/addon-ts-sdk/blob/main/docs/guides/deployment-and-operations.md)

## Repository development

From a repository checkout, run the creator directly with:

```bash
node ./create-clockify-addon/bin/create-clockify-addon.mjs ./my-addon
```

Repository verification packs both packages, imports the installed creator artifact, generates all
four variants, installs the packed SDK, executes the Node scaffolds and real local `workerd` routes,
and separately Wrangler-dry-runs both Worker entry points. Generated projects do not rely on
monorepo source imports.
