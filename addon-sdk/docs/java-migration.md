# Java to TypeScript Migration Guide

This guide maps the Clockify Java Addon SDK to `@apet97/clockify-addon-sdk`. Use schema 1.5 for a new add-on. The builders for schemas 1.2-1.4 give compatibility and Java parity. Schema 1.6 adds webhook and component values. Import from the package and its subpaths, not from `src/**`.

## Core runtime

| Java                          | TypeScript                                                                                           |
| ----------------------------- | ---------------------------------------------------------------------------------------------------- |
| `Addon<M>`                    | `Addon<M>`, an abstract class of the package root                                                    |
| `AddonServlet`                | `createExpressAddonHandler` from `/adapters/express`, or `handleFetchRequest` from `/adapters/fetch` |
| `EmbeddedServer`              | `createNodeHttpAddonServer` from `/adapters/node`                                                    |
| `RequestHandler<HttpRequest>` | `RequestHandler`: `async (request: AddonRequest) => AddonResponse`                                   |
| `Filter` / `FilterChain`      | `AddonMiddleware`                                                                                    |
| `Addon.Request`               | `AddonRequest`                                                                                       |
| `HttpResponse`                | `AddonResponse`                                                                                      |

## Clockify layer

| Java                                                 | TypeScript                                                                        |
| ---------------------------------------------------- | --------------------------------------------------------------------------------- |
| `ClockifyAddon`                                      | `ClockifyAddon`                                                                   |
| `ClockifyManifest`, `ClockifyManifest.v1_4Builder()` | `ClockifyManifest` with versioned builders. Use `ClockifyManifest.v1_5Builder()`. |
| `ClockifyComponent.builder()`                        | `ClockifyComponent.v1_5Builder()`, and a factory for each other schema version    |
| `ClockifyResource`                                   | `ClockifyResource`                                                                |
| `ClockifySignatureParser`                            | `ClockifySignatureParser` or `createClockifySignatureParser()`                    |
| `ClockifySignatureParser.CLAIM_*`                    | The `ClockifySignatureClaims` const object                                        |
| `ClockifySignatureParser.ISSUER`                     | `CLOCKIFY_JWT_ISSUER`                                                             |
| `ClockifySignatureParser.ADDON`                      | `CLOCKIFY_JWT_ADDON_TYPE`                                                         |

The TypeScript package also has helpers that Java does not have: [`ClockifyAddonClient`](./api-reference.md#entry-points), verification wrappers, installation-store encryption, webhook idempotency leases, runtime manifest validation and the browser-only `/ui` entry point.

## Component registration

### Java

```java
ClockifyAddon addon = new ClockifyAddon(
    ClockifyManifest.v1_4Builder()
        .key("my-addon")
        .name("My Add-on")
        .baseUrl("https://example.com")
        .requireProPlan()
        .build()
);

addon.registerComponent(
    ClockifyComponent.builder()
        .activityTab()
        .allowAdmins()
        .path("/tab")
        .label("My Tab")
        .build(),
    new RequestHandler() {
        @Override
        public void handle(HttpServletRequest req, HttpServletResponse res) {
            // ...
        }
    }
);
```

### TypeScript

```typescript
import { ClockifyAddon, ClockifyManifest, ClockifyComponent } from "@apet97/clockify-addon-sdk";

const addon = new ClockifyAddon(
  ClockifyManifest.v1_5Builder()
    .key("my-addon")
    .name("My Add-on")
    .baseUrl("https://example.com")
    .requireProPlan()
    .build(),
);

addon.registerComponent(
  ClockifyComponent.v1_5Builder().activityTab().allowAdmins().path("/tab").label("My Tab").build(),
  async (request) => {
    return {
      status: 200,
      headers: { "content-type": "text/html" },
      body: "<h1>My Tab Content</h1>",
    };
  },
);
```

See also the [API reference](./api-reference.md), the generated [public API snapshot](https://github.com/apet97/addon-ts-sdk/blob/main/addon-sdk/public-api.snapshot.md) and the maintainer [Java parity evidence map](https://github.com/apet97/addon-ts-sdk/blob/main/docs/maintainers/java-parity/evidence-map.md).
