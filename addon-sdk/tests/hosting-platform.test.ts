import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { proposeAddon, startAddonRequest } from "create-clockify-addon";
import { describe, expect, it, onTestFinished } from "vitest";
import { compileSpec } from "../../create-clockify-addon/src/compile.mjs";
import { decisionsOf, summarizeDecisions } from "../../create-clockify-addon/src/decisions.mjs";

const onNode = {
  specVersion: 2,
  key: "timesheet-reminders",
  name: "Timesheet reminders",
  description: "Reminds each person whose timesheet waits.",
  runtime: "node",
  store: "sqlite",
};
const onWorkers = { ...onNode, runtime: "worker", store: "d1" };
const onPostgres = { ...onNode, store: "postgres" };

const nudges =
  "Every morning, remind each person whose timesheet of last week waits for them. It has to run on Cloudflare " +
  "Workers with a D1 database, not on a server of our own.";

/** Whether the request raises the question where the add-on of this spec runs, and why. */
function asked(request: string, spec: object) {
  const states = decisionsOf(spec, compileSpec(spec), request);
  const found = summarizeDecisions(states).find(
    ({ id }: { id: string }) => id === "hosting.platform",
  );
  return found && { open: found.open, triggers: found.triggers };
}

describe("a request that names the platform", { timeout: 300_000 }, () => {
  it("raises the question when the spec has another runtime or store", () => {
    expect(asked(nudges, onNode)).toEqual({
      open: true,
      triggers: [
        "the request names Cloudflare, and the spec has the runtime `node` with the store `sqlite`",
      ],
    });
    // The products have the same names in each language.
    for (const [request, spec] of [
      ["Podsetnik ide preko Cloudflare Workers.", onNode],
      ["Keep the reminders in our PostgreSQL server.", onNode],
      ["Keep the reminders in Postgres.", onWorkers],
      ["It must run on our own machine with Node.js.", onWorkers],
      ["Keep the reminders in a SQLite file.", onPostgres],
    ] as const)
      expect(asked(request, spec)?.open, request).toBe(true);
  });

  it("raises nothing when the spec has what the request names, or when it names nothing", () => {
    for (const [request, spec] of [
      [nudges, onWorkers],
      ["Keep the reminders in Postgres.", onPostgres],
      ["Run it with Node.js and a SQLite file.", onNode],
      // D1 is a SQLite database.
      ["Run it on Cloudflare, with SQLite.", onWorkers],
      ["Let our workers see who stops for lunch at the node of the line.", onNode],
      ["Remind each person whose timesheet waits.", onWorkers],
    ] as const)
      expect(asked(request, spec), request).toBeUndefined();
  });

  it("is a question of the proposal, and an answer holds the spec to it", async () => {
    const directory = await mkdtemp(join(tmpdir(), "hosting-platform-"));
    onTestFinished(() => rm(directory, { recursive: true, force: true }));
    await startAddonRequest({ directory, request: nudges });
    await writeFile(join(directory, "addon.spec.json"), JSON.stringify(onNode));
    await writeFile(
      join(directory, "workflow/invariants.ts"),
      `import { defineInvariants } from "@apet97/clockify-addon-sdk/testing";
export const invariants = defineInvariants({
  invariants: [{ name: "each person gets one reminder", check: (world) => world.compared(1, "a person") }],
  steps: [{ name: "the schedule runs", run: () => undefined }],
});
`,
    );
    const { decisions } = await proposeAddon({ directory });
    // The other question is the hour of "every morning".
    expect(decisions.filter(({ open }) => open).map(({ id }) => id)).toEqual([
      "hosting.platform",
      "request.measure",
    ]);
    const proposal = await readFile(join(directory, "workflow/PROPOSAL.md"), "utf8");
    expect(proposal).toContain("### `hosting.platform`: Where does the add-on run");
    expect(proposal).toContain("the request names Cloudflare");

    const decided = (choice: string, spec: object) => () =>
      compileSpec({ ...spec, decisions: { "hosting.platform": { choice, by: "answered" } } });
    expect(decided("worker-d1", onNode)).toThrow(
      /E_DECISION_CONTRADICTED .*hosting\.platform.*Set `runtime` to `worker` and `store` to `d1`/,
    );
    expect(decided("node-sqlite", onWorkers)).toThrow(/E_DECISION_CONTRADICTED/);
    expect(decided("worker-d1", onWorkers)).not.toThrow();
    expect(decided("node-sqlite", onNode)).not.toThrow();
    expect(decided("node-postgres", onPostgres)).not.toThrow();
  });
});
