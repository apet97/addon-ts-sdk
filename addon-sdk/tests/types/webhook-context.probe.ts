import { expectTypeOf } from "vitest";
import type { WebhookEventOf } from "@apet97/clockify115-sdk/webhook-events";
import { defineAddon, handlersFor } from "../../src/define";

const changed = handlersFor().webhook({
  events: ["TIME_ENTRY_UPDATED", "NEW_TAG"],
  handler(ctx) {
    // @ts-expect-error A tag payload has no time interval until the event is narrowed.
    void ctx.payload.timeInterval;
    if (ctx.event === "TIME_ENTRY_UPDATED") void ctx.payload.timeInterval.start;
    else expectTypeOf(ctx.payload).toEqualTypeOf<WebhookEventOf<"NEW_TAG">>();
  },
});
defineAddon({ key: "probe", name: "Probe", webhooks: [changed] });
