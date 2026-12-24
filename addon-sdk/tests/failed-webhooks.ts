import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import { expect } from "vitest";
import { defineAddon, job, webhook } from "../src/define";

export const DAY = 86_400_000;
const baseUrl = "https://failed.example";

/** An add-on whose webhook handler fails until it is repaired. Then it starts a job. */
export function repairable(store: "sqlite" | "d1") {
  const state = { broken: true, seen: [] as string[], ran: [] as string[] };
  const addon = defineAddon({
    key: "failed",
    name: "Failed",
    baseUrl,
    store,
    jobs: { note: job({ run: (ctx) => void state.ran.push(ctx.workspaceId) }) },
    webhooks: {
      tags: webhook({
        events: ["NEW_TAG"],
        async handler(ctx) {
          if (state.broken) throw new TypeError("own secret");
          state.seen.push(`${ctx.workspaceId} ${ctx.payload.name}`);
          await ctx.jobs.start("note");
        },
      }),
    },
  });
  return { addon, state };
}

/** A workspace that has the add-on, and how Clockify sends it a new tag. */
export async function workspaceOf(
  { addon }: ReturnType<typeof repairable>,
  workspaceId: string,
  handler: (request: Request) => Promise<Response>,
) {
  const emulator = emulateAddon({
    manifest: (await addon.compile()).manifest,
    workspaceId,
    handler,
  });
  const send = async (name: string) =>
    (await emulator.sendWebhook("NEW_TAG", { id: name.padEnd(24, "0"), name, workspaceId })).status;
  return {
    emulator,
    send,
    ids: { workspaceId: emulator.workspaceId, addonId: emulator.addonId },
    async install() {
      expect((await emulator.sendLifecycle("INSTALLED")).status).toBe(204);
    },
  };
}
