import { cp, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { nodeNotice } from "../../create-clockify-addon/src/node-version.mjs";
import { project, run, timeoutMs } from "./creator-projects.js";

const repository = resolve(import.meta.dirname, "../..");
const packages = join(repository, "node_modules");
const creator = "create-clockify-addon/bin/create-clockify-addon.mjs";
const finish = "The add-on is done only when npm run verify passes.";
const commands = "Run npm test, then npm run format, then npm run verify.";
/** Eight handlers. A lifecycle hook may stay empty, so seven are work. */
const spec = {
  specVersion: 2,
  key: "week-hours",
  name: "Week hours",
  runtime: "node",
  store: "sqlite",
  views: { week: { uses: ["timeEntries.listForUser"] } },
  webhooks: {
    projects: { events: ["NEW_PROJECT"] },
    tags: { events: ["NEW_TAG"] },
    tasks: { events: ["NEW_TASK"] },
    clients: { events: ["NEW_CLIENT"] },
  },
  lifecycle: { installed: {} },
  jobs: { hourly: {}, nightly: {} },
};

async function temporary() {
  const directory = await mkdtemp(join(tmpdir(), "next-steps-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

const notice = nodeNotice(process.versions.node)?.message;
/** The printed lines. On a Node version older than a project needs, the creator says so on stderr, which `run` puts last. */
const printed = (output: string) =>
  output
    .trimEnd()
    .split("\n")
    .filter((line) => line !== notice);

/** The lines that the creator prints for a project. */
function lines(directory: string, args: readonly string[], bin = join(repository, creator)) {
  const { status, output } = run(directory, process.execPath, [bin, directory, ...args]);
  expect(status, output).toBe(0);
  return printed(output);
}

async function withSpec(content: object) {
  const file = join(await temporary(), "addon.spec.json");
  await writeFile(file, JSON.stringify(content));
  return ["--spec", file];
}

describe("the last lines of the generator", { timeout: timeoutMs }, () => {
  const seven = [
    "Next steps:",
    "1. Run npm install.",
    "2. Write each handler that is still a stub: src/handlers/views.week.ts, src/handlers/webhooks.projects.ts, src/handlers/webhooks.tags.ts, src/handlers/webhooks.tasks.ts, src/handlers/webhooks.clients.ts and 2 more.",
    `3. ${commands}`,
    finish,
  ];

  it("names what is left to do, until only the tests and npm run verify are left", async () => {
    const directory = await temporary();
    const at = (id: string) => join(directory, `src/handlers/${id}.ts`);
    expect(lines(directory, await withSpec(spec))).toEqual([
      `Generated ${directory} (8 handlers, 1 scope)`,
      ...seven,
    ]);
    // A check is a step of its own, so it does not repeat them.
    for (const option of ["--check", "--doctor"])
      expect(lines(directory, [option]).at(-1)).toBe(`Checked ${directory} (8 handlers, 1 scope)`);

    await symlink(packages, join(directory, "node_modules"), "junction");
    const { webhooks, jobs } = spec;
    for (const id of [
      "views.week",
      ...Object.keys(webhooks).map((name) => `webhooks.${name}`),
      ...Object.keys(jobs).map((name) => `jobs.${name}`),
    ].slice(0, -1))
      await writeFile(at(id), "export default () => ({ done: true });\n");
    // A comment writes no handler.
    await writeFile(
      at("jobs.nightly"),
      `// my note\n${await readFile(at("jobs.nightly"), "utf8")}`,
    );
    expect(lines(directory, ["--regenerate"]).slice(1)).toEqual([
      "Next steps:",
      "1. Write each handler that is still a stub: src/handlers/jobs.nightly.ts.",
      `2. ${commands}`,
      finish,
    ]);

    await writeFile(at("jobs.nightly"), "export default () => ({ done: true });\n");
    expect(lines(directory, ["--regenerate"]).slice(1)).toEqual([
      "Next steps:",
      `1. ${commands}`,
      finish,
    ]);
  });

  it("come after the open questions of a shape, which has no stub", async () => {
    const directory = await temporary();
    expect(lines(directory, ["--shape", "team-report"]).slice(-4)).toEqual([
      "Next steps:",
      "1. Run npm install.",
      `2. ${commands}`,
      finish,
    ]);
  });

  it("name the stubs before npm install, when nothing has installed TypeScript yet", async () => {
    // As npx installs the creator: beside Prettier and the two SDKs.
    const modules = join(await temporary(), "node_modules");
    await cp(join(repository, "create-clockify-addon"), join(modules, "create-clockify-addon"), {
      recursive: true,
    });
    for (const name of ["prettier", "@apet97"])
      await symlink(await realpath(join(packages, name)), join(modules, name), "junction");
    const bin = join(modules, creator);
    expect(() => createRequire(bin).resolve("typescript")).toThrow("Cannot find module");
    expect(lines(await temporary(), await withSpec(spec), bin).slice(1)).toEqual(seven);
  });

  it("follow the numbers of handlers and scopes, each with its noun", async () => {
    const directory = await temporary();
    const { specVersion, key, name, runtime, store } = spec;
    const components = { hours: { type: "sidebar" } };
    const small = await withSpec({ specVersion, key, name, runtime, store, components });
    const [first] = lines(directory, small);
    expect(first).toBe(`Generated ${directory} (1 handler, 0 scopes)`);
  });
});

describe("the last line of a command in a generated project", { timeout: timeoutMs }, () => {
  /** A new project that has this one test in place of the generated ones. */
  async function withTest(body: string) {
    const directory = await project({ components: { hours: { type: "sidebar" } } });
    await rm(join(directory, "tests"), { recursive: true });
    await mkdir(join(directory, "tests"));
    await writeFile(
      join(directory, "tests/mine.test.ts"),
      `import { test } from "node:test";\ntest("mine", () => { console.log("my test ran"); ${body} });\n`,
    );
    return directory;
  }

  it("says how the work ends after a type check, tests and a regeneration that passed", async () => {
    const directory = await withTest("");
    for (const args of [["run", "typecheck"], ["test"], ["run", "regenerate"]]) {
      const { status, output } = run(directory, "npm", args);
      expect(status, output).toBe(0);
      expect(printed(output).at(-1), args.join(" ")).toBe(finish);
    }
  });

  it("says it nowhere after a type check and tests that failed", async () => {
    const directory = await withTest("const wrong: string = 1; throw new Error(wrong);");
    for (const args of [["run", "typecheck"], ["test"]]) {
      const { status, output } = run(directory, "npm", args);
      expect(status, output).not.toBe(0);
      expect(output).not.toContain(finish);
    }
  });

  it("says it nowhere in npm run verify and npm run verify:fast", async () => {
    const directory = await withTest("");
    const file = join(directory, "package.json");
    const pkg = JSON.parse(await readFile(file, "utf8"));
    // The checks themselves have their own tests. Here each step but the tests only prints its name.
    const steps = ["typecheck", "spec:check", "lint", "format:check", "planted"];
    for (const name of steps) pkg.scripts[name] = `echo ran ${name}`;
    await writeFile(file, JSON.stringify(pkg));
    const verify = run(directory, "npm", ["run", "verify"]);
    expect(verify.status, verify.output).toBe(0);
    for (const ran of ["my test ran", ...steps.map((name) => `ran ${name}`)])
      expect(verify.output).toContain(ran);
    const fast = run(directory, "npm", ["run", "verify:fast"]);
    expect(fast).toMatchObject({ status: 0, output: expect.stringContaining("ran spec:check") });
    expect(verify.output + fast.output).not.toContain(finish);
  });
});
