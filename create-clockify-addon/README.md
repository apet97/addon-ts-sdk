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

## Generate from a spec

Use a v2 spec to keep routes, settings, storage and the operations allowed in each
handler together. Start with compatible builds of `create-clockify-addon`,
`@apet97/clockify-addon-sdk` and `@apet97/clockify115-sdk` installed in the
project or the directory running the CLI. The two SDK peers are optional for
the original templates. The spec compiler needs the add-on definition API and
the client’s operation and event catalogs.

Save this as `addon.spec.json`.

```json
{
  "specVersion": 2,
  "key": "entry-audit",
  "name": "Entry audit",
  "runtime": "node",
  "store": "sqlite",
  "components": {
    "audit": { "type": "sidebar", "uses": ["workspaces.get"] }
  },
  "webhooks": {
    "count": {
      "events": ["NEW_TIME_ENTRY", "TIME_ENTRY_UPDATED"],
      "uses": ["timeEntries.get"]
    }
  },
  "settings": {
    "kind": "hosted",
    "actions": { "backfill": { "start": "backfill" } }
  },
  "jobs": {
    "backfill": { "concurrency": "one-per-workspace", "uses": ["users.list"] }
  }
}
```

```bash
npx create-clockify-addon ./entry-audit --spec ./addon.spec.json
cd entry-audit
npm install
npm run verify
npm run dev
```

With no directory argument, `--spec` generates beside the input file. The project
copy of `addon.spec.json` points to the installed
`create-clockify-addon/addon.spec.schema.json` for editor completion. Edit that
copy from then on. The manifest defaults to schema `1.6` and plan `FREE`.
`manifest.json` previews the compiled manifest at `https://addon.invalid`.
The running service uses your configured public origin.

### Implement handlers and regenerate

Each declaration creates a matching TypeScript file under `src/handlers/`.
For example, `src/handlers/components.audit.ts` can read the current workspace.

```ts
import type { ComponentHandler } from "../generated/handlers.js";

const audit: ComponentHandler<"components.audit"> = async (ctx) => {
  const workspace = await ctx.clockify.workspaces.get();
  return { name: workspace.name };
};
export default audit;
```

The generated signature limits `ctx.clockify` to this slot’s `uses` and binds
the workspace ID. Webhooks also get the declared events’ decoded payloads.
Managed settings infer `ctx.settings` from fields in tabs and groups. Pick
`kind: "hosted"` for a signed settings page with its own actions and views.
The SDK persists installations and removes them on deletion. Lifecycle
handlers run after those steps. The deletion hook has no Clockify client.

| Command               | Behavior                                                                                                                                       |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run regenerate`  | Runs `--regenerate`. Repeating `--spec addon.spec.json` also rebuilds `src/generated/` and `manifest.json`. Only missing handlers are created. |
| `npm run doctor`      | Runs `--doctor` to validate the spec and identify missing or orphaned handler files.                                                           |
| `npm run spec:check`  | Runs `--check` to include missing, extra or edited generated files. Both checks are read-only.                                                 |
| `npm run verify:fast` | Type-checks the project and checks generated files. The Claude Stop hook runs this command.                                                    |
| `npm run verify`      | Adds ESLint, Prettier and signed end-to-end tests.                                                                                             |
| `npm run dev`         | Reruns the offline test on changes using the local Clockify emulator.                                                                          |

The generator owns `src/generated/`. Keep business logic in handlers. After a
rename, move edits to the new handler and remove the old file when ready. Run
`npm install` after a runtime, store or webhook mode change that updates dependencies.

### Choose a runtime and store

Node projects require Node 24.15.0 or newer. For `npm start`, set
`PUBLIC_BASE_URL` and `CLOCKIFY_PARENT_ORIGIN` to exact HTTPS origins in
the host environment, `.env` on Node, or `.dev.vars` on Workers. SQL stores
also need a stable `ADDON_KEY` containing 32 random bytes encoded as base64.
Keep it in a secret store. Offline tests use a fresh key.

| Runtime        | Store      | Configuration                                                                                                                               |
| -------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Node or Worker | `memory`   | Local development only. Jobs and migrations require SQL.                                                                                    |
| Node           | `sqlite`   | Set `DATABASE_PATH` to a file. Tests use a temporary in-memory SQLite database.                                                             |
| Node           | `postgres` | Set `DATABASE_URL` for the service. Export `CLOCKIFY_TEST_POSTGRES_URL` for tests to create and drop an isolated schema in a test database. |
| Worker         | `d1`       | Replace the placeholder database ID in `wrangler.toml`. Miniflare supplies a local `DB` in tests.                                           |

The default `reconcile` webhook mode handles changes to an entity. Use `once`
when identical decoded payloads represent the same event. The generator hashes
the payload with sorted object keys. The SDK scopes the key to the installation,
path and event. For jobs, pick `parallel`, `one-per-job` or `one-per-workspace`,
or supply `initial`, `open`, `moves` and `kinds` for validation by `defineJobStates`.

### Diagnose a refusal

Errors include a code, the affected item and a reason. Leave `scopes` out to
derive the exact sorted set from all handlers. If supplied, it must match.

| Code                                                         | What to check                                                                                                                         |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| `E_SPEC_SCHEMA`, `E_WEBHOOK_EVENT_UNKNOWN`                   | Check names, paths, route collisions and events. Only widgets take dimensions. The limits are one sidebar and 20 event subscriptions. |
| `E_STORE_RUNTIME`, `E_JOBS_MEMORY`, `E_JOB_STATES`           | Check the store, state table, job name and concurrency policy.                                                                        |
| `E_OPERATION_UNKNOWN`, `E_OPERATION_UNREACHABLE`             | Choose an operation supported by the installed client and available to add-ons.                                                       |
| `E_OPERATION_UNVERIFIED`, `E_OPTIN_INVALID`                  | Only unverified operations qualify for `acceptUnverifiedOperations`.                                                                  |
| `E_AUDIT_BRIDGE`, `E_HANDLER_DELETE_CLOCKIFY`                | Audit operations and Clockify calls from `lifecycle.deleted` are unavailable even with opt-in.                                        |
| `E_SCOPE_MISSING`, `E_SCOPE_UNUSED`                          | Add the scope required by the named operation or remove the unused scope.                                                             |
| `E_MISSING_HANDLER`, `E_UNUSED_HANDLER`, `E_GENERATED_DRIFT` | Regenerate and review orphaned handlers.                                                                                              |
| `E_SPEC_PEER`, `E_SPEC_TARGET`                               | Check installed SDK exports and choose an empty directory or an existing spec project.                                                |

### Generate programmatically

```ts
import {
  generateFromSpec,
  checkGeneratedAddon,
  doctorAddonSpec,
} from "create-clockify-addon";

const directory = "./entry-audit";
await generateFromSpec({ directory, spec: "./addon.spec.json" });
await doctorAddonSpec({ directory });
const { manifest, handlers, scopes } = await checkGeneratedAddon({ directory });
```

Pass an `AddonSpec` object or file path as `spec`. Calling `doctorAddonSpec({ spec })`
with an object and no directory validates the input before generation.
The three functions accept an injected `operations` catalog and return an
`AddonSpecReport`. Catch `AddonSpecError` to read `code`, `item` and `reason`.
For local builds, pass `file:` tarball references as `sdkSpec`, `clientSpec`,
`testkitSpec` and `creatorSpec` to `generateFromSpec`. Install the two SDK
peers beside the creator first so the compiler can read their exports.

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

The four template variants use this layout.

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

Importing `create-clockify-addon` leaves the project untouched. The optional
`sdkSpec` field lets repository tooling substitute a packed SDK. Generated
templates use `^1.4.0` by default.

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

With the built client and testkit in a sibling `clockify-ts-sdk` checkout, the
same gate also packs both peers and exercises all five spec targets. The
PostgreSQL run requires a PostgreSQL 16 test database.
