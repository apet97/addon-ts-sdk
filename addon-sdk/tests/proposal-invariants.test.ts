import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { proposeAddon, startAddonRequest } from "create-clockify-addon";

const rules = "workflow/invariants.ts";

/** What propose says about invariants with this code before the suite and in it, in a project with these other files. */
async function proposed(
  { before = "", inside = "" },
  files: Record<string, string> = {},
): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "proposal-invariants-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  await startAddonRequest({ directory, request: "Count the tags." });
  const spec = {
    specVersion: 2,
    key: "tags",
    name: "Tags",
    description: "Counts tags.",
    runtime: "node",
    store: "sqlite",
    actions: { save: { accessLevel: "EVERYONE" } },
  };
  const suite = `import { defineInvariants } from "@apet97/clockify-addon-sdk/testing";
${before}
export const invariants = defineInvariants({
  runs: 5,
  ${inside}
  invariants: [{
    name: "the clock runs",
    check(world) {
      world.compared(1, "a clock");
      return world.now() > 0;
    },
  }],
  steps: [{ name: "wait", run: () => undefined }],
});
`;
  for (const [name, text] of Object.entries({
    "addon.spec.json": JSON.stringify(spec),
    [rules]: suite,
    ...files,
  })) {
    await mkdir(dirname(join(directory, name)), { recursive: true });
    await writeFile(join(directory, name), text);
  }
  return proposeAddon({ directory }).then(
    () => "accepted",
    (error: Error) => error.message,
  );
}

const helper = "export const limit = 1;\n";

it("refuses invariants that take code from a file outside the approval", async () => {
  for (const [name, before] of [
    ["workflow/limit.ts", 'import { limit } from "./limit.js";\nexport const most = limit;'],
    [
      "src/lib/limit.ts",
      'import { limit } from "../src/lib/limit.js";\nexport const most = limit;',
    ],
    ["workflow/limit.ts", 'export { limit } from "./limit.js";'],
    ["workflow/limit.ts", 'export const limits = () => import("./limit.js");'],
    ["workflow/limit.ts", 'import "./limit.js";'],
  ] as const) {
    const said = await proposed({ before }, { [name]: helper });
    expect(said, before).toContain("E_INVARIANTS_IMPORT");
    expect(said, before).toContain(
      `imports ${name.replace(".ts", ".js")}, which the approval does not cover.`,
    );
  }
}, 300_000);

it("accepts packages, types and the files that come from the spec", async () => {
  const before = `import { localPeriod } from "@apet97/clockify115-sdk/dates";
import type { Limit } from "../src/lib/types.js";
import { type Limit as Same } from "../src/lib/types.js";
import { addon } from "../src/generated/addon.js";
export const used = [localPeriod, addon] satisfies unknown[];
export const none: (Limit | Same)[] = [];`;
  expect(await proposed({ before }, { "src/lib/types.ts": "export type Limit = number;\n" })).toBe(
    "accepted",
  );
}, 300_000);

it("runs the setup of the invariants before anybody approves them", async () => {
  for (const [inside, said] of [
    ['setup() { throw new Error("the setup is broken"); },', "the setup is broken"],
    ['async setup() { await Promise.reject(new Error("too late")); },', "too late"],
    // A later run has another world, and the setup must work there too.
    ['setup({ seed }) { if (seed === 5) throw new Error("no plan"); },', "seed 5: no plan"],
  ] as const) {
    const message = await proposed({ inside });
    expect(message, inside).toMatch(/E_INVARIANTS_SETUP workflow\/invariants\.ts:\d+ /);
    expect(message, inside).toContain(said);
  }
}, 300_000);

it("accepts a setup that prepares Clockify, and one that needs the add-on", async () => {
  const entry = `const at = (hours: number) =>
    new Date(Math.floor(world.now() / 1000) * 1000 - hours * 3_600_000).toISOString();
  const url = world.clock.url + "/workspaces/" + world.workspaceId + "/time-entries";
  const headers = { "x-api-key": "local", "content-type": "application/json" };
  const body = JSON.stringify({ start: at(2), end: at(1), description: "Set up" });
  const saved = await world.userFetch()(new Request(url, { method: "POST", headers, body }));
  if (saved.status !== 201) throw new Error("The entry got " + saved.status);`;
  for (const body of [
    entry,
    // No handler exists yet, so what the add-on answers here says nothing about the setup.
    `const saved = await world.action("/actions/save");
    if (saved.status !== 200) throw new Error("not saved");`,
    'if (!(await world.db.run({ sql: "SELECT 1", params: [] })).length) throw new Error("no row");',
    'if ((await world.finished("job")) !== "succeeded") throw new Error("no job");',
    'if (!(await world.runSchedules()).length) throw new Error("no schedule");',
  ])
    expect(await proposed({ inside: `async setup(world) { ${body} },` }), body).toBe("accepted");
  // A setup may do its work before it returns.
  const inside = 'setup(world) { if (!world.app.jobs.accepting) throw new Error("closed"); },';
  expect(await proposed({ inside })).toBe("accepted");
}, 300_000);
