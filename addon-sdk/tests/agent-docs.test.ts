import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { beforeAll, expect, it, onTestFinished } from "vitest";
import {
  checkAddonScopes,
  generateFromSpec,
  startLocalHost,
  type LocalHostOptions,
} from "create-clockify-addon";
import { createSqliteDatabase } from "../src/stores/sqlite";
import { compileSpec } from "../../create-clockify-addon/src/compile.mjs";
import { project } from "../../create-clockify-addon/src/project.mjs";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import {
  agentDocProblems,
  checkRecipeNames,
  loadTypes,
  renderAgentDocs,
  renderLlms,
  staleAgentDocs,
} from "../../scripts/agent-docs.mjs";

const skill = "create-clockify-addon/skill";
const renderMs = 300_000;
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
  expect(agentDocProblems(files)).toEqual([]);
});

it("fails the check when a page is longer than the shell of an agent shows", () => {
  for (const [name, limit] of [
    [`${skill}/SKILL.md`, 8_000],
    [`${skill}/references/spec.md`, 10_000],
  ] as const) {
    const problems = (text: string) => agentDocProblems({ ...files, [name]: text });
    const stale = `${name}: stale agent doc. Run npm run docs:agents.`;
    expect(problems("x".repeat(limit))).toEqual([stale]);
    // The limit counts bytes: "é" has two.
    expect(problems("é".repeat(limit / 2) + "x")).toEqual([
      stale,
      expect.stringContaining(
        `${name}: ${limit + 1} bytes, and the limit is ${limit}. An agent's shell cuts an answer above about 12,000 characters`,
      ),
    ]);
  }
});

it("refuses a page that names a missing recipe, and a recipe that no page names", () => {
  const start = `${skill}/SKILL.md`;
  expect(() => checkRecipeNames(files)).not.toThrow();
  expect(() =>
    checkRecipeNames({ ...files, [start]: files[start] + "Read `no-such-page.md`.\n" }),
  ).toThrow("SKILL.md names the missing no-such-page.md.");
  expect(() =>
    checkRecipeNames({ ...files, [`${skill}/references/lonely.md`]: "# Lonely\n" }),
  ).toThrow("No page says when to read lonely.md.");
});

it("says how a fault hits one operation, and which kinds of the emulator cannot", () => {
  const recipe = files[`${skill}/references/emulator.md`];
  expect(recipe).toContain("Set `operation` to hit only requests of one Clockify operation");
  expect(recipe).toContain("The kinds `not-visible`, `stale-rates` do not take `operation`.");
});

it("reports a file of the PostgreSQL example that differs from the SQLite one", () => {
  const pg = "examples/required-fields-audit-pg";
  const copies = Object.keys(files).filter((name) => name.startsWith(`${pg}/`));
  expect(copies).toHaveLength(10);
  for (const name of copies)
    expect(staleAgentDocs({ ...files, [name]: `${files[name]}\n` })).toEqual([name]);
  expect(JSON.parse(files[`${pg}/addon.spec.json`]!)).toMatchObject({ store: "postgres" });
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

it(
  "shows every stored rule in the page recipe, also when there are more than one read gives",
  async () => {
    const recipe = files[`${skill}/references/ui-block.md`]!;
    const block = (start: string) => {
      const from = recipe.indexOf(start);
      expect(from).toBeGreaterThan(-1);
      return recipe.slice(from, recipe.indexOf("```", from));
    };
    const directory = resolve(import.meta.dirname, `../.recipe-${crypto.randomUUID()}`);
    onTestFinished(() => rm(directory, { recursive: true, force: true }));
    const { components } = JSON.parse(
      recipe.match(/```json\n([^`]*"rules"[^`]*)```/)![1]!,
    ) as object & { components: object };
    await generateFromSpec({
      directory,
      spec: {
        specVersion: 2,
        key: "recipe",
        name: "Recipe",
        description: "Shows rules.",
        runtime: "node",
        store: "sqlite",
        components,
      } as never,
    });
    const handlers = join(directory, "src/handlers");
    await writeFile(
      join(handlers, "components.rules.ts"),
      block("import { number, text, type DataItem }"),
    );
    await writeFile(
      join(handlers, "components.rules.actions.save.ts"),
      block('import { FormError } from "@apet97/clockify-addon-sdk/ui/blocks";'),
    );
    // The recipe leaves the action that removes a rule as the generated stub.
    const { findings } = await checkAddonScopes({ directory });
    expect(findings.filter(({ code }) => code !== "E_HANDLER_STUB")).toEqual([]);
    const { addon } = (await import(join(directory, "src/generated/addon.ts"))) as {
      addon: LocalHostOptions["addon"];
    };
    const db = createSqliteDatabase(":memory:");
    const host = await startLocalHost({ addon, db });
    onTestFinished(async () => {
      await host.close();
      await db.close();
    });
    await host.install();
    for (let index = 0; index <= 100; index++) {
      const body = { name: `rule-${index}`, hours: index };
      expect((await host.call("/actions/save", { body })).status).toBe(200);
    }
    const { html } = await host.page("/components/rules");
    expect(html.match(/<th scope="row">/g)).toHaveLength(101);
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
