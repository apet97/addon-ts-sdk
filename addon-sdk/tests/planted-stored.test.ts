import { rm } from "node:fs/promises";
import { describe, expect, it, onTestFinished } from "vitest";
import { auditAddon } from "create-clockify-addon";
import { lazyProject } from "./lazy-addon";

/**
 * It stores the length of a week and answers with the last instant of the week before. The audit tries each place for a
 * bug, and one that no test notices costs several runs of the tests. So there are only the places that the test reads.
 */
const stored = `import { json } from "@apet97/clockify-addon-sdk/define";
import type { ViewHandler } from "../generated/handlers.js";

const DAY = 86_400_000;
const END = "2026-11-30T00:00:00Z";

const handler: ViewHandler<"views.lastWeek"> = async (ctx) => {
  const { seconds } = JSON.parse('{"seconds":604800}') as { seconds: number };
  await ctx.storage.put("reports", "week", { hours: seconds / 3600 });
  return json({ users: [], through: new Date(Date.parse(END) - 7 * DAY - 1).toISOString() });
};
export default handler;
`;
const runTimeoutMs = 600_000;

describe("a lazy add-on that shows nothing", { timeout: runTimeoutMs }, () => {
  it("fails the audit for what it stores with ctx.storage, for a period's last instant and for lost deletes", async () => {
    const directory = await lazyProject(
      {
        "views.lastWeek": stored,
        "webhooks.entries": `import type { WebhookHandler } from "../generated/handlers.js";
const handler: WebhookHandler<"webhooks.entries"> = async (ctx) => {
  if (ctx.event === "TIME_ENTRY_DELETED") await ctx.storage.put("deleted", ctx.payload.id, true);
  else await ctx.storage.delete("deleted", ctx.payload.id);
};
export default handler;
`,
      },
      {
        webhooks: {
          entries: {
            events: ["TIME_ENTRY_DELETED", "TIME_ENTRY_RESTORED"],
            uses: ["timeEntries.get"],
          },
        },
      },
    );
    onTestFinished(() => rm(directory, { recursive: true, force: true }));
    const { ready, checks } = await auditAddon({ directory });
    const message = checks.find(({ id }) => id === "planted")?.message ?? "";
    expect(ready).toBe(false);
    expect(message).toMatch(/3600` is always 0\. With it, INSERT INTO clockify_addon_data/);
    expect(message).toMatch(
      /- 7 \* DAY` is .*\+ 7 \* DAY`\. With it, GET \/api\/last-week .*through/,
    );
    expect(message).toMatch(/never learns that an entry was deleted\. With it, INSERT INTO/);
  });
});
