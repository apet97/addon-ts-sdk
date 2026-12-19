import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { beforeAll, expect, it } from "vitest";
import { compileSpec } from "../../create-clockify-addon/src/compile.mjs";
import { project } from "../../create-clockify-addon/src/project.mjs";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import {
  loadTypes,
  renderAgentDocs,
  renderLlms,
  staleAgentDocs,
} from "../../scripts/agent-docs.mjs";

const skill = "create-clockify-addon/skill";
const renderMs = 60_000;
let files: Record<string, string>;

beforeAll(async () => {
  files = await renderAgentDocs();
}, renderMs);

it("keeps the skill, its recipes and its copies equal to a fresh render", () => {
  expect(Object.keys(files)).toEqual(
    expect.arrayContaining([
      `${skill}/SKILL.md`,
      `${skill}/references/spec.md`,
      ".claude/skills/build-clockify-addon/SKILL.md",
      ".agents/skills/build-clockify-addon/SKILL.md",
    ]),
  );
  expect(staleAgentDocs(files)).toEqual([]);
});

it("reports a changed agent doc and a stray recipe", async () => {
  const root = await mkdtemp(join(tmpdir(), "agent-docs-"));
  try {
    for (const [name, text] of Object.entries(files)) {
      await mkdir(dirname(join(root, name)), { recursive: true });
      await writeFile(join(root, name), text);
    }
    expect(staleAgentDocs(files, root)).toEqual([]);
    await writeFile(join(root, ".agents/skills/build-clockify-addon/SKILL.md"), "edited");
    await writeFile(join(root, skill, "references/removed.md"), "old");
    expect(staleAgentDocs(files, root)).toEqual([
      ".agents/skills/build-clockify-addon/SKILL.md",
      `${skill}/references/removed.md`,
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it(
  "refuses a recipe handler that calls an operation outside its uses list",
  () => {
    const spec = {
      specVersion: 2,
      key: "recipe",
      name: "Recipe",
      runtime: "node",
      store: "sqlite",
      jobs: { digest: { every: "day", uses: ["users.list"] } },
    };
    const files = project(compileSpec(spec, { directory: "." }), {});
    files["src/handlers/jobs.digest.ts"] = files["src/handlers/jobs.digest.ts"].replace(
      "() => undefined",
      "(ctx) => ctx.clockify.projects.list()",
    );
    expect(() => loadTypes({ broken: files })).toThrow(
      /\.recipes\/broken\/src\/handlers\/jobs\.digest\.ts: Property 'projects' does not exist/,
    );
  },
  renderMs,
);

const model = () =>
  JSON.parse(
    readFileSync(
      createRequire(import.meta.url).resolve("@apet97/clockify115-sdk/behavior-model.json"),
      "utf8",
    ),
  );

it("renders llms.txt from the behaviour model and fails the check when a model value changes", async () => {
  expect(files["llms.txt"]).toContain("Of 175 operations");
  const changed = model();
  changed.policies.policies.find((p: { id: string }) => p.id === "addon.hintCap").value = 45000;
  const fresh = await renderLlms(files, { model: changed });
  expect(fresh).toContain("waits at most\n  45000 ms");
  expect(fresh).not.toEqual(files["llms.txt"]);
  expect(staleAgentDocs({ ...files, "llms.txt": fresh })).toEqual(["llms.txt"]);
});

it("fails the llms.txt check when a public export is removed", async () => {
  const read = (name: string) => {
    const text = readFileSync(new URL(`../../${name}`, import.meta.url), "utf8");
    if (name !== "addon-sdk/package.json") return text;
    const manifest = JSON.parse(text);
    delete manifest.exports["./jobs"];
    return JSON.stringify(manifest);
  };
  const fresh = await renderLlms(files, { read });
  expect(fresh).not.toContain("`jobs`");
  expect(staleAgentDocs({ ...files, "llms.txt": fresh })).toEqual(["llms.txt"]);
});

it("refuses to render llms.txt when the model lacks a policy it cites", async () => {
  const changed = model();
  changed.policies.policies = changed.policies.policies.filter(
    (p: { id: string }) => p.id !== "addon.waits",
  );
  await expect(renderLlms(files, { model: changed })).rejects.toThrow(/no policy addon.waits/);
});
