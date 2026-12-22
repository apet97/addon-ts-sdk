import { CLOCKIFY_WEBHOOK_EVENT_NAMES } from "@apet97/clockify115-sdk/webhook-events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { proposeAddon, startAddonRequest } from "create-clockify-addon";
import { undoableDeletions } from "../../create-clockify-addon/src/late-deletions.mjs";

const spec = (webhooks: object) => ({
  specVersion: 2,
  key: "late-deletions",
  name: "Late deletions",
  description: "Lists the entries of a workspace.",
  runtime: "node",
  store: "sqlite",
  webhooks,
});

async function folder() {
  const directory = await mkdtemp(join(tmpdir(), "late-deletions-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

it("names each deletion that the event table can undo", () => {
  const events: readonly string[] = CLOCKIFY_WEBHOOK_EVENT_NAMES;
  const restored = events
    .filter((event) => event.endsWith("_RESTORED"))
    .map((event) => event.replace("_RESTORED", "_DELETED"));
  expect([...undoableDeletions].sort()).toEqual(restored.sort());
});

it("shows a webhook that believes such a deletion as a risk in the proposal", async () => {
  const directory = await folder();
  await startAddonRequest({ directory, request: "List the entries." });
  const events = ["TIME_ENTRY_DELETED", "TIME_ENTRY_RESTORED"];
  const risks = async (webhook: object) => {
    await writeFile(
      join(directory, "addon.spec.json"),
      JSON.stringify(spec({ entries: { events, ...webhook } })),
    );
    await proposeAddon({ directory });
    return readFile(join(directory, "workflow/PROPOSAL.md"), "utf8");
  };
  await writeFile(
    join(directory, "workflow/invariants.ts"),
    `import { defineInvariants } from "@apet97/clockify-addon-sdk/testing";
export const invariants = defineInvariants({
  invariants: [{ name: "holds", check: () => undefined }],
  steps: [{ name: "the schedule runs", run: () => undefined }],
});
`,
  );
  const risk =
    "`webhooks.entries` gets `TIME_ENTRY_DELETED` but calls no operation that reads the record.";
  expect(await risks({})).toContain(risk);
  expect(await risks({ uses: ["timeEntries.get"] })).not.toContain(risk);
  // Another operation does not show the entry. A list of the entries does.
  expect(await risks({ uses: ["users.getCurrentUser", "tags.list"] })).toContain(risk);
  expect(await risks({ uses: ["timeEntries.listForUser"] })).not.toContain(risk);
}, 60_000);
