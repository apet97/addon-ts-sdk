# @apet97/clockify-addon-sdk

A TypeScript SDK for the server side of a Clockify add-on. It builds and serves the manifest, routes Clockify's requests and verifies component, lifecycle and webhook context. `ClockifyAddonClient` handles add-on token exchange, settings and authenticated transport. The package is not a general Clockify entity REST SDK.

> Independent, unofficial project. Not affiliated with, endorsed by, or supported by Clockify or
> CAKE.com. "Clockify" is referenced only to describe what this library is compatible with.

## Install

Until version 2 is on npm, this command installs 1.3.1. To use what this page describes, [pack the source](#unreleased-changes) instead.

```bash quick-start=install
npm install @apet97/clockify-addon-sdk
```

The package ships ESM and CommonJS builds with type declarations. You need Node 24.15 or later to build an add-on: this repository, the creator and every generated project use it. The published packages also run in an application on Node 22.13 or later.

## Imports

The root entry point is runtime-neutral:

```typescript
import { ClockifyAddon, ClockifyManifest } from "@apet97/clockify-addon-sdk";
import { ClockifyAddonClient } from "@apet97/clockify-addon-sdk/client";
```

```javascript
const { ClockifyAddon, ClockifyManifest } = require("@apet97/clockify-addon-sdk");
const { ClockifyAddonClient } = require("@apet97/clockify-addon-sdk/client");
```

Import each host adapter from its own subpath. [Entry points](docs/api-reference.md#entry-points) lists every subpath. See [Defining and running an add-on](docs/api-reference.md#defining-and-running-an-add-on) to declare handlers, derive scopes and use SQL storage. See [optional peers](docs/dependency-strategy.md#optional-peers) for client and database requirements.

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

Clockify fetches `${baseUrl}/manifest` over public HTTPS. It cannot reach `localhost`. For development, start a tunnel (`npx ngrok http 8080` or `npx cloudflared tunnel --url http://localhost:8080`) and use its URL as `baseUrl`. The address of `cloudflared tunnel --url` changes at each start, and Clockify keeps the old one until you uninstall and install again. For more than one session, use a [tunnel with a fixed address](https://github.com/apet97/addon-ts-sdk/blob/main/docs/guides/local-host.md#real-webhooks-through-a-cloudflare-tunnel).

## Product surface

- **Manifest builders** for schema versions 1.2–1.6. `.build()` exists only after every required step is set.
- **Router.** It serves `/manifest` and trims one trailing slash before it matches. It returns 404 when no route owns a path, 405 with `Allow` when the path exists for another method, and 500 when a handler fails.
- **Token helpers:** the built-in platform public key, a parser factory, RS256 JWT verification, component `auth_token` and lifecycle-header helpers, admin-role checks and environment URL normalization.
- **Verified handler wrappers** that return `401 Unauthorized` for a failed component, lifecycle, installed-lifecycle or webhook check.
- **Lifecycle payload guards** that validate documented lifecycle bodies and narrow verified claims before you store installation or webhook-token data, with stable webhook-path normalization.
- **Setting helpers** that pair value types with `TXT`, `NUMBER`, `CHECKBOX`, `LINK`, dropdown and user dropdown settings.
- **Storage contracts:** installation-store encryption and webhook idempotency leases. Deletion is generation-aware only when you supply `installedAt`. The documented Clockify `DELETED` payload has no generation, so unqualified cleanup is unconditional.
- **`validateClockifyManifest()`** validates runtime objects against the embedded draft-04 schemas.
- **`createClockifyHtmlResponse()` and `createClockifyJsonResponse()`** apply the browser response security baseline.
- **`ClockifyAddonClient`** for token exchange, structured settings and server-side requests with encoded path and query input, `X-Addon-Token` and fail-closed redirect handling.
- **`@apet97/clockify-addon-sdk/ui`** for exact-origin iframe messaging, admin-role checks, theme, language and date helpers.
- **`create-clockify-addon`** generates Node or Worker projects with tests and checks. They serve nothing until you configure the public origin, the parent origin and the database.

## Node and Express runtimes

`createNodeHttpAddonServer` applies the SDK's request-body limit before dispatch. Your application starts the process.

For Express, use the structurally typed optional adapter and set your own body parsers and their limit:

```typescript
import type { IncomingMessage } from "node:http";
import express from "express";
import { createExpressAddonHandler } from "@apet97/clockify-addon-sdk/adapters/express";

/** The sender of an incoming call signs these bytes. */
const keepBytes = (req: IncomingMessage & { rawBody?: Buffer }, _res: unknown, bytes: Buffer) => {
  req.rawBody = bytes;
};

const app = express();
app.use(express.json({ limit: "1mb", verify: keepBytes }));
// A Slack command and many forms are not JSON. The add-on reads their text.
app.use(express.text({ limit: "1mb", verify: keepBytes, type: () => true }));
app.use(createExpressAddonHandler(addon));
```

## Fetch and edge runtimes

`handleFetchRequest()` adapts the router to Fetch `Request` and `Response` objects. In Hono, Cloudflare Workers, Bun or Deno, create the addon outside the request callback and pass each request to the adapter:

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

Cloudflare Workers is a tested runtime. The `workers-compat/` CI job runs the built SDK inside workerd on every push to `main` and every pull request: the Fetch adapter, manifest serving and RS256 verification. This path uses only Web APIs, so **no `nodejs_compat` compatibility flag is required**. The Node and Express adapters are on separate subpaths and never enter a Worker bundle.

## Testing helpers

Sign test tokens to run the verification helpers without a live Clockify environment. [Testing](docs/api-reference.md#testing) lists the other helpers.

```typescript
import { ClockifySignatureParser } from "@apet97/clockify-addon-sdk";
import { generateTestKeys, signTestToken } from "@apet97/clockify-addon-sdk/testing";

const { privateKey, publicKey } = await generateTestKeys();
const token = await signTestToken(privateKey, "my-addon-key", { workspaceId: "w-1" });

const claims = await new ClockifySignatureParser("my-addon-key", publicKey).parseClaims(token);
```

## Snippets

`snippets/*` in the repository are reference code to copy, not standalone projects: each imports `../../src` and has no `package.json`. Copy a file into a project that depends on `@apet97/clockify-addon-sdk` and change the import path. The tests run the snippets only inside this repository.

## Local Clockify replay

In the repository, this command boots `snippets/secure-server` with fake signed test tokens, replays manifest, component, lifecycle and webhook requests, prints each status and keeps the server running:

```bash
npm run dev:clockify-local
```

For automation, add `-- --once`. The replay does not call Clockify and does not produce usable credentials.

## Unreleased changes

To use unreleased code in another project, pack a tarball from the repository:

```bash
git clone https://github.com/apet97/addon-ts-sdk.git
cd addon-ts-sdk
npm ci
npm run local:setup   # needs Git and Make
npm run build
npm pack --ignore-scripts -w @apet97/clockify-addon-sdk

cd /path/to/your-project
npm install "/path/to/addon-ts-sdk/apet97-clockify-addon-sdk-<version>.tgz"
```

Do not use the Git URL of the repository root as a dependency. npm then installs the private workspace root, not this package.

## Schema versions

The SDK supports six manifest schemas: 1.2, 1.3, 1.4, 1.5, 1.5.1 and 1.6. Versions 1.2–1.4 and 1.5.1 come from Java SDK resources. Versions 1.5 and 1.6 come from the Clockify schema endpoint.

- `ClockifyManifest.builder()` builds 1.5.
- `ClockifyManifest.v1_5_1Builder()` emits the exact patch version. `generated.v1_5_1` has its types and enums, including the webhook event `TIME_OFF_REQUEST_STARTED`.
- Version 1.6 adds the component location `timeentries.action.uiblocks`.

`npm run verify:schema-live` compares every version in the provenance inventory with the live endpoint.

The package exports the vendored schema JSON files and the provenance file:

```typescript
import manifestSchema15 from "@apet97/clockify-addon-sdk/schemas/clockify-manifests/1.5.json" with { type: "json" };
import schemaProvenance from "@apet97/clockify-addon-sdk/schemas/clockify-manifests/provenance.json" with { type: "json" };

console.log(manifestSchema15.version);
console.log(schemaProvenance.supportedVersions);
```

These imports are untyped (`any`). For a typed manifest, use the generated models and builders.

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
