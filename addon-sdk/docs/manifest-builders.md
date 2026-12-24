# Manifest and Component Builders

The builders are generated from the vendored Clockify manifest schemas 1.2, 1.3, 1.4, 1.5, 1.5.1 and 1.6. A type-state pattern forces you to set the required fields in order: `key`, `name`, `baseUrl`, `minimalSubscriptionPlan`. The generated interfaces and builder steps carry the schema descriptions as JSDoc.

```typescript
import { ClockifyManifest } from "@apet97/clockify-addon-sdk";

// Compile-time checks force you to chain required fields: key -> name -> baseUrl -> minimalSubscriptionPlan
const manifest = ClockifyManifest.v1_5Builder()
  .key("my-addon")
  .name("My Add-on")
  .baseUrl("https://example.com")
  .requireBasicPlan()
  .build();
```

- `ClockifyManifest.builder()` is an alias for `v1_5Builder()`. Use schema 1.5 for a new manifest.
- The other factories are `v1_2Builder()`, `v1_3Builder()`, `v1_4Builder()`, `v1_5_1Builder()` and `v1_6Builder()`.
- The root model type parameters and convenience enums default to 1.4 for Java parity. When your manifest uses another version, choose the matching factory and generated types.
- `build()` throws `Error("Required field '<name>' is missing.")` when a required field is missing.

## Enum helper methods

The builders have helper methods for the schema enums. For version-specific enum constants and model types, use `generated.v1_5.*` (or the module of your version).

| Enum               | Methods                                                                                                                                                                                                   |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Subscription plan  | `requireFreePlan()`, `requireBasicPlan()`, `requireStandardPlan()`, `requireProPlan()`, `requireEnterprisePlan()`                                                                                         |
| Access level       | `allowAdmins()`, `allowEveryone()`                                                                                                                                                                        |
| Lifecycle event    | `onInstalled()`, `onDeleted()`, `onSettingsUpdated()`, `onStatusChanged()`                                                                                                                                |
| Component location | `sidebar()`, `widget()`, `activityTab()`, `scheduleTab()`, `teamTab()`, `projectsTab()`, `reportsTab()`, `approvalsTab()`, `timeoffTab()`, `invoicesAction()`, `timeentriesActionUiblocks()` (schema 1.6) |

## What each schema version adds

| Version | Content                                                                                                                                                                |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1.4     | The component `invoices.action`.                                                                                                                                       |
| 1.5     | Webhook events such as `TIME_ENTRY_SPLIT`, `PROJECT_UPDATED` and `EXPENSE_CREATED`, which 1.4 does not have.                                                           |
| 1.5.1   | The literal version `"1.5.1"` and the webhook `TIME_OFF_REQUEST_STARTED` (`onTimeOffRequestStarted()`). Use `ClockifyManifest.v1_5_1Builder()` and `generated.v1_5_1`. |
| 1.6     | The 1.5.1 webhook and the component location `timeentries.action.uiblocks` (`timeentriesActionUiblocks()`). Use `ClockifyManifest.v1_6Builder()` and `generated.v1_6`. |

## Validation

`validateClockifyManifest()`, `assertClockifyManifest()` and `createValidatedClockifyAddon()` choose a generated static Draft-04 validator by `schemaVersion`. See [Dependency strategy](./dependency-strategy.md#published-dependency-boundary) for why these validators run in Node and Workers.

## Runtime Marketplace helpers

The builders cover the schema only. The [request verification helpers](./token-validation.md) cover webhook event headers, lifecycle token headers, `X-Addon-Token` and region-specific URL claims.

For structured settings, helpers such as `createClockifyNumberSetting()` and `createClockifyDropdownSingleSetting()` make schema-compatible setting objects and pair the setting type with its TypeScript value type.
