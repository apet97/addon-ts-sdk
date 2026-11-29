import { ClockifyAddon, generated } from "../../src";

const _validComponent = generated.v1_4
  .ClockifyComponentBuilder()
  .type("sidebar")
  .allowAdmins()
  .path("/ui")
  .label("UI")
  .build();
void _validComponent;

// @ts-expect-error build() does not exist on the first required step (key)
generated.v1_4.ClockifyManifestBuilder().build();

// @ts-expect-error build() does not exist on the first required step (type)
generated.v1_4.ClockifyComponentBuilder().build();

// @ts-expect-error build() is not available until accessLevel/path/label are set
generated.v1_4.ClockifyComponentBuilder().sidebar().build();

// @ts-expect-error "invoices.action" is not a valid v1.2 component type
generated.v1_2.ClockifyComponentBuilder().type("invoices.action");

const _validWebhook = generated.v1_4
  .ClockifyWebhookBuilder()
  .event("NEW_PROJECT")
  .path("/hooks/np")
  .build();
void _validWebhook;

const _validLifecycle = generated.v1_4
  .ClockifyLifecycleEventBuilder()
  .path("/lc/install")
  .onInstalled()
  .build();
void _validLifecycle;

// @ts-expect-error build() does not exist on the first required step (event)
generated.v1_4.ClockifyWebhookBuilder().build();

// @ts-expect-error build() does not exist on the first required step (path)
generated.v1_4.ClockifyLifecycleEventBuilder().build();

const _v15Manifest = generated.v1_5
  .ClockifyManifestBuilder()
  .key("k")
  .name("n")
  .baseUrl("https://example.com/addon")
  .requireProPlan()
  .build();
const _v15Addon = new ClockifyAddon(_v15Manifest);
void _v15Addon;
