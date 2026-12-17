import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { beforeAll, expect, it } from "vitest";
import { compileSpec } from "../../create-clockify-addon/src/compile.mjs";
import { project } from "../../create-clockify-addon/src/project.mjs";
import { loadTypes, renderAgentDocs, staleAgentDocs } from "../../scripts/agent-docs.mjs";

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
