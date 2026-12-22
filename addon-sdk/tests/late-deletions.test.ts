import { CLOCKIFY_WEBHOOK_EVENT_NAMES } from "@apet97/clockify115-sdk/webhook-events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { generateFromSpec, proposeAddon, startAddonRequest } from "create-clockify-addon";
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

it("tells the author of a webhook handler to read the record on a deletion that a person can undo", async () => {
  const directory = await folder();
  await generateFromSpec({
    directory,
    spec: spec({
      entries: {
        events: ["TIME_ENTRY_UPDATED", "TIME_ENTRY_DELETED"],
        uses: ["timeEntries.get"],
      },
      tags: { events: "TAG_DELETED", uses: ["tags.get"] },
    }) as never,
  });
  const stub = (id: string) => readFile(join(directory, `src/handlers/webhooks.${id}.ts`), "utf8");
  expect(await stub("entries")).toContain(
    "// TIME_ENTRY_DELETED can arrive after a person restored the record. Read the record on a deletion too",
  );
  // A refusal for another reason, such as 403, does not confirm the deletion.
  expect(await stub("entries")).toContain("does not have the record");
  expect(await stub("entries")).toContain("not after another refusal, such as 401 or 403");
  // Nobody can restore a tag, so its deletion is final.
  expect(await stub("tags")).not.toContain("restored");
});

it("shows a webhook that believes such a deletion as a risk in the proposal", async () => {
  const directory = await folder();
  await startAddonRequest({ directory, request: "List the entries." });
  const risks = async (webhook: object) => {
    await writeFile(
      join(directory, "addon.spec.json"),
      JSON.stringify(spec({ entries: { events: ["TIME_ENTRY_DELETED"], ...webhook } })),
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
  expect(await risks({ mode: "once" })).toContain(risk);
  expect(await risks({ uses: ["timeEntries.get"] })).not.toContain(risk);
  // Another operation does not show the entry. A list of the entries does.
  expect(await risks({ uses: ["users.getCurrentUser", "tags.list"] })).toContain(risk);
  expect(await risks({ uses: ["timeEntries.listForUser"] })).not.toContain(risk);
});
