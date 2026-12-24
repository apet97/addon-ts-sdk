# Manifest and Registration

A component, lifecycle event or webhook works only when the manifest has its descriptor and a handler is bound to its exact path and method. Register descriptors with `registerComponent`, `registerLifecycleEvent` and `registerWebhook`: build the base manifest, and let these calls add each descriptor as they bind its route.

Clockify first requests `GET /manifest` from the public base URL that you submit in the developer workspace. Then it calls the declared paths: components with `GET`, lifecycle events and webhooks with `POST`.

## Register and validate

1. Take the production origin from `PUBLIC_BASE_URL`.
2. Use one schema version for the manifest and every descriptor.
3. Register every handler before you serve traffic.
4. Call `finalizeClockifyAddon(addon)` after the last registration.

```typescript
import {
  ClockifyComponent,
  ClockifyManifest,
  createValidatedClockifyAddon,
  finalizeClockifyAddon,
  resolveClockifyPublicOrigin,
} from "@apet97/clockify-addon-sdk";

export function createAddon(environment: {
  readonly PUBLIC_BASE_URL?: string;
}) {
  const origin = resolveClockifyPublicOrigin({
    publicBaseUrl: environment.PUBLIC_BASE_URL,
  });
  const component = ClockifyComponent.v1_5Builder()
    .sidebar()
    .allowEveryone()
    .path("/component")
    .label("Clockify Add-on")
    .build();
  const manifest = ClockifyManifest.v1_5Builder()
    .key("replace-with-your-unique-addon-key")
    .name("Clockify Add-on")
    .baseUrl(origin)
    .requireBasicPlan()
    .build();
  const addon = createValidatedClockifyAddon(manifest);

  addon.registerVerifiedComponent(component, {}, async () => ({ status: 204 }));
  finalizeClockifyAddon(addon);
  return addon;
}
```

`ClockifyManifest.v1_5Builder()` and the matching descriptor factories give schema 1.5 objects. `createValidatedClockifyAddon()` validates the base manifest against the embedded draft-04 schema and registers `GET /manifest`. See [Manifest builders](../../addon-sdk/docs/manifest-builders.md) for the other schema versions.

For imported JSON without a version, `normalizeClockifyManifestSchemaVersion(manifest, version)` returns a tagged copy and rejects a conflicting existing version. `validateClockifyMarketplaceRules(manifest)` returns issue paths, for example for a manifest editor. It checks the schema, the 20-webhook and one-sidebar limits, and structured settings.

## Registration rules

- A descriptor that is not in the manifest is added only after its route binds.
- An identical predeclared descriptor binds its handler and is not added twice.
- A different descriptor on a used path is rejected before the route or the manifest changes.
- Do not keep a second hand-written list of descriptors, unless you bind handlers to identical predeclared entries.

Paths match exactly. See [Routing](../../addon-sdk/docs/routing.md) for path rules, named segments, `404` and `405`.

## Failure behavior

| Condition                                                         | Result                                                 |
| ----------------------------------------------------------------- | ------------------------------------------------------ |
| Missing or invalid `PUBLIC_BASE_URL`                              | Configuration fails. No production origin is invented. |
| Schema-invalid base manifest                                      | `createValidatedClockifyAddon()` throws                |
| Invalid path, or a second `registerHandler` for a method and path | Setup throws                                           |
| Another descriptor on a used path                                 | Throws, and leaves no partial route or manifest entry  |
| An equal descriptor registered again                              | Nothing happens. The first handler stays.              |

Treat a manifest change as an API change: inspect the served JSON, validate it and confirm that the public deployment has every declared route.

## Prove it

```bash
curl --fail-with-body "https://<your public host>/manifest"
```

In this repository:

```bash
npm test -w @apet97/clockify-addon-sdk -- tests/clockify.test.ts tests/router.test.ts tests/perfect-foundations.test.ts
```

In a generated project, run `npm run typecheck`, then request `/manifest` through the public origin, not only through localhost.

## Reference

- [Getting started](../getting-started.md)
- [How an add-on works](../how-an-addon-works.md)
- [`ClockifyAddon` registration source](../../addon-sdk/src/clockify/clockify-addon.ts)
- [Runtime manifest validation](../../addon-sdk/src/clockify/clockify-manifest-validation.ts)
