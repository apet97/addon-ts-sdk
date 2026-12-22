import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  approveAddon,
  auditAddon,
  generateApprovedAddon,
  proposeAddon,
  startAddonRequest,
} from "create-clockify-addon";
import { handler, idleJob, lazyInvariants, spec } from "./lazy-addon";

const modules = resolve(import.meta.dirname, "../../node_modules");
const runTimeoutMs = 600_000;

describe("a lazy add-on that shows nothing", { timeout: runTimeoutMs }, () => {
  it("fails the audit for what it stores with ctx.storage, for a period's last instant and for lost deletes", async () => {
    const directory = await mkdtemp(join(tmpdir(), "planted-stored-"));
    onTestFinished(() => rm(directory, { recursive: true, force: true }));
    await startAddonRequest({ directory, request: "Store who logged how many hours last week." });
    await symlink(modules, join(directory, "node_modules"), "dir");
    await writeFile(
      join(directory, "addon.spec.json"),
      JSON.stringify({
        ...spec,
        webhooks: {
          entries: {
            events: ["TIME_ENTRY_DELETED", "TIME_ENTRY_RESTORED"],
            uses: ["timeEntries.get"],
          },
        },
      }),
    );
    await writeFile(join(directory, "workflow/invariants.ts"), lazyInvariants);
    await proposeAddon({ directory });
    await approveAddon({ directory, by: "the test", unattended: true });
    await generateApprovedAddon({ directory });
    const stored = handler.replace(
      /return json\(\{[^]*?\n {2}\}\);/,
      `await ctx.storage.put("reports", "last-week", {
    longest,
    hours: people.map(({ id }) => (lengths.get(id) ?? 0) / 3600),
  });
  return json({ users: [], through: new Date(Date.parse(week.end) - 7 * DAY - 1).toISOString() });`,
    );
    expect(stored).toContain("ctx.storage.put");
    await writeFile(join(directory, "src/handlers/components.hours.views.lastWeek.ts"), stored);
    await writeFile(join(directory, "src/handlers/jobs.hourly.ts"), idleJob);
    await writeFile(
      join(directory, "src/handlers/webhooks.entries.ts"),
      `import type { WebhookHandler } from "../generated/handlers.js";
const handler: WebhookHandler<"webhooks.entries"> = async (ctx) => {
  if (ctx.event === "TIME_ENTRY_DELETED") await ctx.storage.put("deleted", ctx.payload.id, true);
  else await ctx.storage.delete("deleted", ctx.payload.id);
};
export default handler;
`,
    );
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
