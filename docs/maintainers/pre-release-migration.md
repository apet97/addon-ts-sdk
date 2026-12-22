# 1.0 API Migration

Use this note to read examples and migration reports from before 1.0.

Before the public `1.0.0` release, the root stopped re-exporting the Node-only adapters, so that browser and Worker code can import the runtime-neutral entry point.

```ts
// Before: root or aggregate adapter import
// After:
import { createNodeHttpAddonServer } from "@apet97/clockify-addon-sdk/adapters/node";
import { createExpressAddonHandler } from "@apet97/clockify-addon-sdk/adapters/express";
import { handleFetchRequest } from "@apet97/clockify-addon-sdk/adapters/fetch";
```

Manifest, router, builder, verification, lifecycle and settings symbols kept their names. Use the granular adapter imports in new code. `/adapters` stays as a source-compatibility entry point.
