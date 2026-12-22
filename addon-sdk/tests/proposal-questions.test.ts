import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { proposeAddon, startAddonRequest } from "create-clockify-addon";

/** A new request whose spec names one operation, with the invariants file as the start command writes it. */
async function started() {
  const directory = await mkdtemp(join(tmpdir(), "proposal-questions-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  await startAddonRequest({ directory, request: "Show the hours of each person last week." });
  await writeFile(
    join(directory, "addon.spec.json"),
    JSON.stringify({
      specVersion: 2,
      key: "hours",
      name: "Hours",
      description: "Shows hours.",
      runtime: "node",
      store: "sqlite",
      components: { page: { type: "sidebar", uses: ["timeEntries.listForUser", "users.list"] } },
    }),
  );
  return directory;
}
const refusal = (directory: string) =>
  proposeAddon({ directory }).then(
    () => undefined,
    (error: { code: string; message: string }) => error,
  );
const withoutSteps = `import { defineInvariants } from "@apet97/clockify-addon-sdk/testing";
export const invariants = defineInvariants({
  invariants: [{ name: "hours add up", check: (world) => world.compared(1, "an entry") }],
  steps: [],
});
`;

it("prints the open questions before the invariants exist", async () => {
  const directory = await started();
  const questions = ["period.timeZone: ", "period.weekStart: ", "people.viewers: "];
  const file = join(directory, "workflow/invariants.ts");
  for (const [text, code, missing] of [
    [await readFile(file, "utf8"), "E_WORKFLOW", "Declare at least one business invariant"],
    [withoutSteps, "E_WORKFLOW_FINDINGS", "does not load: Declare at least one step."],
  ] as const) {
    await writeFile(file, text);
    const error = await refusal(directory);
    expect(error).toMatchObject({ code });
    expect(error!.message).toContain(missing);
    for (const question of questions) expect(error!.message).toContain(question);
    // Each question comes with the edit of the spec that answers it.
    expect(error!.message).toContain('"by": "answered"');
  }
});
