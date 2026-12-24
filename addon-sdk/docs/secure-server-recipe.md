# Secure Server Recipe

The security-sensitive server flow of one add-on, from registration to `DELETED`. The [builder guides](https://github.com/apet97/addon-ts-sdk/blob/main/docs/getting-started.md) have the step-by-step tutorial.

## Build and register schema 1.5 descriptors

Register each descriptor with `registerComponent()`, `registerLifecycleEvent()` or `registerWebhook()`, so that the route and the manifest stay in step. Use the matching `v1_5Builder()` factories. See [Routing](./routing.md#path-constraints) for path rules.

```typescript
const manifest = ClockifyManifest.v1_5Builder()
  .key("secure-addon")
  .name("Secure add-on")
  .baseUrl(publicOrigin)
  .requireProPlan()
  .build();
const addon = createValidatedClockifyAddon(manifest);
const parser = createClockifySignatureParser(manifest.key);
```

## Verify and store INSTALLED

`withClockifyInstalledLifecycleRequest()` and the registration shortcut below verify the single `X-Addon-Lifecycle-Token` JWT and match its workspace and add-on IDs to the payload. See [Token signature validation](./token-validation.md) for the `exp` rules.

Keep the payload `authToken`, its webhook tokens and the service URLs on the server. The durable store must commit the whole record atomically. The encrypted store wrapper makes one save with the payload's `apiUrl`, the signed `backendUrl` and ciphertext.

```typescript
const installationStore = wrapClockifyInstallationStoreWithEncryption(durableStore, codec);

addon.registerVerifiedInstalledLifecycle(
  "/lifecycle/installed",
  { parser },
  async (_req, payload, claims) => {
    await installationStore.save({
      ...payload,
      backendUrl: claims.backendUrl,
      installedAt: Date.now(),
    });
    return { status: 204 };
  },
);
```

## Render a verified component

`withClockifyVerifiedComponentRequest()` verifies the single `auth_token` query value before your code authorizes or renders. Return HTML with `createClockifyHtmlResponse()` and the exact Clockify parent origin.

```typescript
addon.registerComponent(
  ClockifyComponent.v1_5Builder()
    .activityTab()
    .allowAdmins()
    .path("/component")
    .label("Secure component")
    .build(),
  withClockifyVerifiedComponentRequest(parser, async (_request, claims) => {
    if (!isClockifyAdminRole(claims.workspaceRole)) {
      return { status: 403, body: "Admins only" };
    }
    return createClockifyHtmlResponse("<main>Secure component</main>", {
      frameAncestors: [clockifyParentOrigin],
    });
  }),
);
```

Never put the component token in logs, persistence, rendered HTML, redirects, analytics or browser storage.

## Verify stored-token webhooks

Store each webhook token from `INSTALLED` by workspace, add-on, event type and registered path. The webhook wrapper requires exactly one token source, fixed or lookup. A lookup runs only after the signature, the event and a nonblank signed installation context pass.

```typescript
addon.registerVerifiedWebhook(
  ClockifyWebhook.v1_5Builder().onExpenseCreated().path("/webhooks/expense-created").build(),
  { parser, installationStore, baseUrl: manifest.baseUrl },
  verifiedExpenseHandler,
);
```

The registration takes the expected event and path from the descriptor. For a wrapper with an explicit lookup, pass `getExpectedWebhookAuthToken: createClockifyInstallationWebhookTokenLookup(installationStore, path, { baseUrl: manifest.baseUrl })`. `verifyClockifyWebhookRequest()` takes a fixed token or the same lookup, and returns a result object.

## Make webhook work idempotent

Authentication does not make work idempotent. Inside the verified handler:

- Build a stable key from the verified installation context, the event type and an identifier of the change from the body: the record ID for a created or deleted record, the record ID and a digest of the body for an update. Two updates with the same body then count as one.
- Do not use the `Idempotency-Key` header: it is new for each attempt. Clockify sends no event ID.
- Omit `owner`, so that each attempt has a unique owner.
- Use a store with `claimState` to tell completed work from an active attempt.

```typescript
const result = await runClockifyIdempotentWebhook(
  leases,
  {
    key: stableEventKey,
    distinguishInProgress: true,
    leaseMs: 30_000,
  },
  async () => {
    await applyExpenseOnce(request.body);
    return { status: 204 };
  },
);
if (result.status === "duplicate") {
  return { status: result.duplicateReason === "completed" ? 204 : 503 };
}
return result.value;
```

In production, `claim`, `complete` and `release` must be durable, atomic and conditional on the current owner. An exception, a 429 or a 5xx result releases the lease, so a later delivery can retry. Completed work stays claimed. See [Webhooks and idempotency](https://github.com/apet97/addon-ts-sdk/blob/main/docs/guides/webhooks-and-idempotency.md).

## Call Marketplace endpoints

Load the decrypted installation token and its verified `backendUrl` only in server-side work:

```typescript
const record = await installationStore.load(workspaceId, addonId);
if (!record) throw new Error("Installation unavailable");
const client = ClockifyAddonClient.fromInstallation(record);

const settings = await client.getSettings(record.workspaceId);
const userToken = await client.exchangeUserToken(userId);
```

The client sends `X-Addon-Token` and encodes each path segment you supply. It retries safe requests within its limits. It sends a mutation again only after Clockify's own rate-limit refusal (a `429` that Clockify answers before it applies the write). Do not use the component `auth_token` as the installation credential. See [Calling Clockify](https://github.com/apet97/addon-ts-sdk/blob/main/docs/guides/calling-clockify.md).

## Handle DELETED

Register `DELETED` with `withClockifyDeletedLifecycleRequest()`, await your cleanup and make it idempotent. The documented payload has no `installedAt`, so `workspaceId` and `addonId` delete the installation unconditionally. Do not take a generation from the request time.

```typescript
addon.registerLifecycleEvent(
  ClockifyLifecycleEvent.v1_5Builder().path("/lifecycle/deleted").onDeleted().build(),
  withClockifyDeletedLifecycleRequest(parser, async (_request, payload) => {
    await installationStore.delete({
      workspaceId: payload.workspaceId,
      addonId: payload.addonId,
    });
    await removeInstallationOwnedResources(payload.workspaceId, payload.addonId);
    return { status: 204 };
  }),
);
```

After you register all routes, call `finalizeClockifyAddon(addon)` before you pass the add-on to the runtime adapter. It validates the manifest with its descriptors.

## Run locally and deploy

`npm run dev:clockify-local -- --once` signs local test tokens and replays the secure example. Before you deploy, follow [Deployment and operations](https://github.com/apet97/addon-ts-sdk/blob/main/docs/guides/deployment-and-operations.md). Then probe `/manifest` and run the full flow in an authenticated Clockify developer workspace. Local replay and CI are not live proof.

## Boundary

`ClockifyAddonClient` covers Marketplace-specific token exchange, structured settings and generic authenticated requests. It has no entity-specific methods, such as one for projects or time entries. An add-on made with [`defineAddon`](api-reference.md#defining-and-running-an-add-on) calls those through `ctx.clockify`, the Clockify SDK, and has SQL storage and durable jobs. The package has no hosting and no business workflows.
