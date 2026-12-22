# @apet97/clockify-addon-sdk

A TypeScript SDK for the server side of a Clockify add-on: typed manifest builders, a request
router, runtime adapters, Clockify request verification, installation storage contracts, and
Marketplace-specific client helpers.

> Independent, unofficial project. Not affiliated with, endorsed by, or supported by Clockify or
> CAKE.com. "Clockify" is referenced only to describe what this library is compatible with.

It builds and serves an add-on manifest, routes the requests Clockify sends to it, and verifies
component, lifecycle, and webhook context. `ClockifyAddonClient` handles add-on token exchange,
settings, and authenticated transport; the package is not a general Clockify entity REST SDK.

## Install

Install the public package from npm:

```bash quick-start=install
npm install @apet97/clockify-addon-sdk
```

Ships ESM and CommonJS builds with type declarations. You need Node 24.15 or later to build an add-on: this repository, the creator and every generated project use it. The published packages also run in an application on Node 22.13 or later.

## Imports

The root entry point is runtime-neutral and supports both ESM and CommonJS:

```typescript
import { ClockifyAddon, ClockifyManifest } from "@apet97/clockify-addon-sdk";
import { ClockifyAddonClient } from "@apet97/clockify-addon-sdk/client";
```

```javascript
const { ClockifyAddon, ClockifyManifest } = require("@apet97/clockify-addon-sdk");
const { ClockifyAddonClient } = require("@apet97/clockify-addon-sdk/client");
```

Import host integrations from the granular subpath for the runtime you use:

| Import path                                   | Purpose                                  |
| --------------------------------------------- | ---------------------------------------- |
| `@apet97/clockify-addon-sdk/clockify`         | Clockify builders, models, and verifiers |
| `@apet97/clockify-addon-sdk/client`           | `ClockifyAddonClient`                    |
| `@apet97/clockify-addon-sdk/ui`               | Browser bridge and preference helpers    |
| `@apet97/clockify-addon-sdk/adapters/node`    | Node `http` adapter                      |
| `@apet97/clockify-addon-sdk/adapters/express` | Express adapter                          |
| `@apet97/clockify-addon-sdk/adapters/fetch`   | Standard Fetch adapter                   |
| `@apet97/clockify-addon-sdk/testing`          | Test keys and signed-token helpers       |

The [API reference](docs/api-reference.md#defining-and-running-an-add-on) shows how to declare
handlers, derive scopes, and run a definition with SQL storage on Node or Workers. See the
[optional peers](docs/dependency-strategy.md#optional-peers) for client and database requirements.

### Contributing or testing unreleased changes

Use the repository checkout when contributing or testing a change that has not been released:

```bash
# Clone the source repository.
git clone https://github.com/apet97/addon-ts-sdk.git
cd addon-ts-sdk
npm ci

# Verify and inspect the package contents without leaving a tarball.
npm run ci:verify
npm pack --dry-run -w @apet97/clockify-addon-sdk

# When another local project needs an unreleased package, create and install a tarball intentionally.
cd addon-sdk
npm pack
npm install "/absolute/path/to/apet97-clockify-addon-sdk-<version>.tgz"
```

Do not use the repo-root Git URL as an npm package dependency: npm installs the private workspace
root rather than this SDK package. Pack a tarball from `addon-sdk/` when another project needs to
consume unreleased code.

## Quick start

```typescript
import {
  ClockifyAddon,
  ClockifyManifest,
  ClockifyComponent,
  createClockifySignatureParser,
  isClockifyAdminRole,
  verifyClockifyComponentRequest,
} from "@apet97/clockify-addon-sdk";
import { createNodeHttpAddonServer } from "@apet97/clockify-addon-sdk/adapters/node";

// 1. Build the manifest using the versioned builder
const manifest = ClockifyManifest.v1_5Builder()
  .key("my-clockify-addon")
  .name("My Add-on")
  .baseUrl("https://example.com/addon")
  .requireBasicPlan()
  .build();

// 2. Initialize the addon
const addon = new ClockifyAddon(manifest);
const parser = createClockifySignatureParser("my-clockify-addon");

// 3. Register a component and verify Clockify's signed auth_token on every request
addon.registerComponent(
  ClockifyComponent.v1_5Builder()
    .activityTab()
    .allowAdmins()
    .path("/component")
    .label("Activity Tab")
    .build(),
  async (request) => {
    const verification = await verifyClockifyComponentRequest(parser, request);
    if (!verification.ok) {
      return { status: 401, body: "Unauthorized" };
    }
    if (!isClockifyAdminRole(verification.claims.workspaceRole)) {
      return { status: 403, body: "Admins only" };
    }

    return {
      status: 200,
      headers: { "content-type": "text/html" },
      body: "<html><body>Hello Clockify!</body></html>",
    };
  },
);

// 4. Start the server
const server = createNodeHttpAddonServer(addon);
server.listen(8080, () => {
  console.log("Addon server running on port 8080");
});
```

Clockify fetches `${baseUrl}/manifest` over public HTTPS — it cannot reach `localhost`. During
development, expose your server with a tunnel (`npx ngrok http 8080` or
`npx cloudflared tunnel --url http://localhost:8080`) and use the printed tunnel URL as `baseUrl`.

## Product surface

- **Manifest builders** for schema versions 1.2–1.6. Required fields are enforced at the type
  level: the chain will not expose `.build()` until every required step is set.
- **Router** that serves `/manifest`, trims one trailing slash before matching, returns 404 when no
  route owns a path, returns 405 with `Allow` when the path exists for another method, and contains
  handler failures as 500 responses.
- **Clockify token helpers** — built-in platform public key, parser factory, RS256 JWT
  verification, component `auth_token` and lifecycle-header helpers, admin-role checks, and
  environment URL normalization.
- **Verified handler wrappers** that compose the token helpers into small route handlers returning
  `401 Unauthorized` for failed component, lifecycle, installed lifecycle, and webhook checks.
- **Lifecycle payload guards** that validate documented lifecycle bodies and narrow verified claims
  before persisting installation or webhook-token data, plus stable webhook-path normalization for
  storage and lookup.
- **Structured setting helpers** for common setting types, keeping value types paired with
  `TXT`, `NUMBER`, `CHECKBOX`, `LINK`, dropdown, and user dropdown settings.
- **Adapters** for Node `http`, Express, and the Fetch API (Hono, Cloudflare Workers, Bun, Deno).
- **`ClockifyAddonClient`** for add-on token exchange, structured settings, and authenticated
  server-side requests with encoded path/query input and `X-Addon-Token`, with fail-closed redirect
  handling.

## Node and Express runtimes

The quick start uses `createNodeHttpAddonServer` from the Node-only adapter subpath. It applies the
SDK's request-body limit before dispatch and leaves process startup with the application.

Express applications use the structurally typed optional adapter and configure their own body
parser limit:

```typescript
import express from "express";
import { createExpressAddonHandler } from "@apet97/clockify-addon-sdk/adapters/express";

const app = express();
app.use(express.json({ limit: "1mb" }));
app.use(createExpressAddonHandler(addon));
```

## Fetch and edge runtimes

`handleFetchRequest()` adapts the framework-free router to standard Fetch `Request` and `Response`
objects. In Hono, Cloudflare Workers, Bun, Deno, or another Fetch-compatible runtime, keep the addon
instance outside the request callback and pass each incoming request through the adapter:

```typescript
import { Hono } from "hono";
import { ClockifyAddon, ClockifyManifest } from "@apet97/clockify-addon-sdk";
import { handleFetchRequest } from "@apet97/clockify-addon-sdk/adapters/fetch";

const manifest = ClockifyManifest.v1_5Builder()
  .key("edge-addon")
  .name("Edge Add-on")
  .baseUrl("https://example.com/addon")
  .requireBasicPlan()
  .build();

const addon = new ClockifyAddon(manifest);
const app = new Hono();

app.all("*", (c) => handleFetchRequest(addon, c.req.raw));
```

For a plain Fetch handler, return `handleFetchRequest(addon, request)` from `fetch(request)`.

### Cloudflare Workers support

Cloudflare Workers is a tested runtime: the `workers-compat/` CI gate runs the locally built SDK
shape inside workerd on every push to `main` and every pull request, covering the Fetch adapter,
manifest serving, and RS256 signature verification. The SDK uses only Web APIs on this path (Fetch, WebCrypto through `jose`),
so **no `nodejs_compat` compatibility flag is required**. The Node and Express adapters live on
separate subpaths and never enter a Worker bundle.

## Testing helpers

The `@apet97/clockify-addon-sdk/testing` subpath exports `generateTestKeys()` and `signTestToken()`
for signing RS256 add-on JWTs in your own tests, so you can exercise the verification helpers without
a live Clockify environment:

```typescript
import { ClockifySignatureParser } from "@apet97/clockify-addon-sdk";
import { generateTestKeys, signTestToken } from "@apet97/clockify-addon-sdk/testing";

const { privateKey, publicKey } = await generateTestKeys();
const token = await signTestToken(privateKey, "my-addon-key", { workspaceId: "w-1" });

const claims = await new ClockifySignatureParser("my-addon-key", publicKey).parseClaims(token);
```

## Complete toolkit

- `validateClockifyManifest()` validates runtime objects against the embedded draft-04 schemas.
- `createClockifyHtmlResponse()` and `createClockifyJsonResponse()` apply the browser response
  security baseline.
- `ClockifyAddonClient` provides claim-driven token exchange and structured-settings transport.
- Installation-store encryption and webhook idempotency leases cover server credential workflows.
  Generation-aware deletion applies only when the caller supplies `installedAt`; the documented
  Clockify `DELETED` payload has no generation, so unqualified cleanup is unconditional.
- `@apet97/clockify-addon-sdk/ui` provides exact-origin iframe messaging, admin-role checks, theme,
  language, and date helpers.
- `create-clockify-addon` scaffolds Node or Worker projects that fail closed until production origin,
  parent-origin, persistence and webhook processing are configured.

## Snippets

`snippets/*` are copy-in reference code, not standalone runnable projects — each imports `../../src`
directly and has no `package.json` of its own. Copy the file you need into a project that depends on
`@apet97/clockify-addon-sdk` and adjust the import path. This package's own test suite and
`npm run dev:clockify-local` run them in place, inside this repository, as regression coverage; that
in-repo execution is not a claim that the files work unmodified outside it.

## Local Clockify replay

Run the secure example as a local Clockify emulator/playground:

```bash
npm run dev:clockify-local
```

The command boots `snippets/secure-server`, generates fake signed test tokens with the SDK testing
helpers, replays manifest/component/lifecycle/webhook requests, prints the status transcript, and
then keeps the server running for manual inspection. For automation, use:

```bash
npm run dev:clockify-local -- --once
npm run verify:fast
```

The replay uses local-only keys and tokens. It does not call Clockify and does not produce usable
Clockify credentials.

## Schema versions

The SDK supports six manifest schemas from 1.2 through 1.6. Versions 1.2–1.4 and 1.5.1
come from Java SDK resources. Versions 1.5 and 1.6 come from the Clockify schema endpoint.
`ClockifyManifest.v1_5_1Builder()` emits the exact patch version and `generated.v1_5_1`
exposes its types and enums, including the webhook event `TIME_OFF_REQUEST_STARTED`.
Version 1.6 adds the component location `timeentries.action.uiblocks`. The unversioned
`ClockifyManifest.builder()` still builds 1.5. Run `npm run verify:schema-live` to compare
every version in the provenance inventory with the live endpoint.

The packaged tarball intentionally exposes the vendored schema JSON files. ESM consumers can
import a schema or the provenance file directly:

```typescript
import manifestSchema15 from "@apet97/clockify-addon-sdk/schemas/clockify-manifests/1.5.json" with { type: "json" };
import schemaProvenance from "@apet97/clockify-addon-sdk/schemas/clockify-manifests/provenance.json" with { type: "json" };

console.log(manifestSchema15.version);
console.log(schemaProvenance.supportedVersions);
```

These direct JSON imports are untyped data (`any`) — no `.d.ts` is generated for them. For a typed
manifest shape, use the generated TS models (`ClockifyManifest`, `ClockifyManifest.v1_5Builder()`,
etc.) instead of reading the schema JSON directly.

## Documentation

- [Builder getting started](https://github.com/apet97/addon-ts-sdk/blob/main/docs/getting-started.md)
- [Complete add-on lifecycle](https://github.com/apet97/addon-ts-sdk/blob/main/docs/how-an-addon-works.md)
- [Installation and storage](https://github.com/apet97/addon-ts-sdk/blob/main/docs/guides/installation-and-storage.md)
- [Components and UI](https://github.com/apet97/addon-ts-sdk/blob/main/docs/guides/components-and-ui.md)
- [Webhooks and idempotency](https://github.com/apet97/addon-ts-sdk/blob/main/docs/guides/webhooks-and-idempotency.md)
- [Calling Clockify](https://github.com/apet97/addon-ts-sdk/blob/main/docs/guides/calling-clockify.md)
- [Java Migration Guide](./docs/java-migration.md)
- [API Reference](./docs/api-reference.md)
- [Manifest Builders](./docs/manifest-builders.md)
- [Routing and Middleware](./docs/routing.md)
- [Token Signature Validation](./docs/token-validation.md)
- [Secure Server Recipe](./docs/secure-server-recipe.md)
- [Dependency Strategy](./docs/dependency-strategy.md)
