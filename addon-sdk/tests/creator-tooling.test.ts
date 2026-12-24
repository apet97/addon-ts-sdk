import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  checkAddonReadiness,
  checkAddonScopes,
  generateFromSpec,
} from "../../create-clockify-addon/src/index.mjs";
import { cronAdvice } from "../../create-clockify-addon/src/cron.mjs";
import {
  nodeNotice,
  packageNode,
  projectNode,
} from "../../create-clockify-addon/src/node-version.mjs";

const repository = resolve(import.meta.dirname, "../..");
const timeoutMs = 300_000;

async function generated(spec: object) {
  const directory = await mkdtemp(join(tmpdir(), "tooling-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  await generateFromSpec({
    directory,
    spec: {
      specVersion: 2,
      key: "tooling",
      name: "Tooling",
      runtime: "node",
      store: "sqlite",
      ...spec,
    },
  });
  await symlink(join(repository, "node_modules"), join(directory, "node_modules"), "dir");
  return { directory, at: (name: string) => join(directory, name) };
}

const tool = (directory: string, ...args: string[]) => {
  const [bin = "", ...rest] = args;
  return spawnSync(process.execPath, [join(repository, "node_modules", bin), ...rest], {
    cwd: directory,
    encoding: "utf8",
  });
};

describe("indexed access in a generated project", () => {
  it.each([
    ["node", "sqlite"],
    ["node", "postgres"],
    ["node", "memory"],
    ["worker", "d1"],
    ["worker", "memory"],
  ])(
    "demands the guard for a missing match in a %s project with %s, and lint accepts the guard",
    async (runtime, store) => {
      const { directory, at } = await generated({
        runtime,
        store,
        // One slot of each kind, so that every generated file is there to check.
        components: { panel: { type: "sidebar", actions: { save: {} }, views: { list: {} } } },
        webhooks: { projects: { events: ["NEW_PROJECT"], uses: ["projects.get"] } },
        lifecycle: { installed: {} },
        links: { decide: { title: "Decide", submit: true } },
        settings: { kind: "hosted" },
        ...(store !== "memory" && { jobs: { sweep: { every: "15 minutes" } } }),
      });
      await mkdir(at("src/lib"), { recursive: true });
      const clock = (hour: string) => `export function minutes(text: string): number {
  const [, hour] = /^(\\d+)?:/.exec(text) ?? [];
  return Number(${hour}) * 60;
}
export function first(names: readonly string[]): string {
  return names[0]${hour === "hour" ? "" : ' ?? "none"'};
}
`;
      await writeFile(at("src/lib/clock.ts"), clock("hour ?? 0"));
      const tsc = () => tool(directory, "typescript/bin/tsc", "--noEmit");
      expect(tsc().stdout).toBe("");
      const lint = tool(directory, "eslint/bin/eslint.js", "src/lib", "--max-warnings=0");
      expect(lint.stdout).toBe("");
      expect(lint.status).toBe(0);
      await writeFile(at("src/lib/clock.ts"), clock("hour"));
      expect(tsc().stdout).toContain("src/lib/clock.ts(6,3): error TS2322");
    },
    timeoutMs,
  );
});

describe("the Node version", () => {
  it("is one statement in the tools, the engines and the message", async () => {
    const engines = (file: string) => JSON.parse(readFileSync(file, "utf8")).engines.node;
    expect(engines(join(repository, "create-clockify-addon/package.json"))).toBe(
      `>=${packageNode}`,
    );
    for (const target of [
      { runtime: "node", store: "sqlite" },
      { runtime: "worker", store: "d1" },
    ]) {
      const { at } = await generated({ ...target, components: { panel: { type: "sidebar" } } });
      expect(engines(at("package.json"))).toBe(`>=${projectNode}`);
    }
    expect(nodeNotice("24.15.0")).toBeUndefined();
    expect(nodeNotice("26.0.0")).toBeUndefined();
    expect(nodeNotice("24.9.1")).toEqual({
      stop: false,
      message:
        "You need Node 24.15.0 or later to build an add-on. This is Node 24.9.1. The command runs, but the tests of the project can fail for this reason alone.",
    });
    expect(nodeNotice("22.12.9")).toEqual({
      stop: true,
      message: "You need Node 24.15.0 or later to build an add-on. This is Node 22.12.9.",
    });
  });

  /** Run the creator as if this were another Node version. */
  async function creatorOn(version: string, ...args: string[]) {
    const directory = await mkdtemp(join(tmpdir(), "old-node-"));
    onTestFinished(() => rm(directory, { recursive: true, force: true }));
    const preload = join(directory, "old.cjs");
    await writeFile(
      preload,
      `Object.defineProperty(process, "versions", { value: { ...process.versions, node: "${version}" } });`,
    );
    return spawnSync(
      process.execPath,
      [
        "--require",
        preload,
        join(repository, "create-clockify-addon/bin/create-clockify-addon.mjs"),
        ...args,
      ],
      { encoding: "utf8" },
    );
  }

  it("stops the creator with that message before it loads", async () => {
    const run = await creatorOn("20.19.0", "--help");
    expect(run.status).toBe(1);
    expect(run.stderr).toBe(
      "You need Node 24.15.0 or later to build an add-on. This is Node 20.19.0.\n",
    );
  });

  it(
    "goes on with a warning for a command on a spec project",
    async () => {
      const example = join(repository, "examples/data-feeds");
      const run = await creatorOn("22.24.0", example, "--check");
      expect(run.status).toBe(0);
      expect(run.stderr).toBe(
        "You need Node 24.15.0 or later to build an add-on. This is Node 22.24.0. The command runs, but the tests of the project can fail for this reason alone.\n",
      );
      expect((await creatorOn("22.24.0", "--help")).stderr).toBe("");
    },
    timeoutMs,
  );
});

/** An npm in front of the PATH that answers `npm audit` with this text. */
async function auditSays(directory: string, answer: object) {
  const bin = join(directory, "node_modules_bin");
  await mkdir(bin);
  await writeFile(
    join(bin, "npm"),
    `#!/bin/sh\ncat <<'ANSWER'\n${JSON.stringify(answer)}\nANSWER\nexit 1\n`,
    { mode: 0o755 },
  );
  const path = process.env.PATH;
  process.env.PATH = bin + delimiter + path;
  try {
    const report = await checkAddonReadiness({ directory, planted: false });
    return report.checks.find(({ id }) => id === "dependencies");
  } finally {
    process.env.PATH = path;
  }
}

describe("the dependency audit", () => {
  const lockless = {
    error: { code: "ENOLOCK", summary: "This command requires an existing lockfile." },
  };
  /** Give the project a node_modules of its own, as npm install does. */
  async function installed(directory: string) {
    const [packages, own] = [repository, directory].map((from) => join(from, "node_modules"));
    await rm(own!);
    await mkdir(own!);
    for (const name of await readdir(packages!))
      await symlink(join(packages!, name), join(own!, name), "junction");
  }

  it.each([
    [
      "skips a machine that does not reach the registry, because that says nothing about the add-on",
      { message: "request to https://registry.npmjs.org failed", error: { summary: "" } },
      {
        status: "skip",
        message:
          "Not checked, which says nothing about the add-on: npm audit got no answer from the npm registry on this machine. Before you publish, run npm audit --omit=dev on a machine with network access.",
      },
    ],
    [
      "warns about a project without a lockfile",
      lockless,
      {
        status: "warn",
        message:
          "The project has no package-lock.json, so npm audit cannot check its production dependencies. Run npm install and commit the lockfile.",
      },
      installed,
    ],
    [
      "gives no advice to install in a project whose packages are a link to a checkout",
      lockless,
      {
        status: "skip",
        message:
          "Not checked, which says nothing about the add-on: node_modules is a link to a checkout of the packages, so the project has no package-lock.json. Do not run npm install in it. Before you publish, install the packages from npm in a copy of the project and run npm audit --omit=dev there.",
      },
    ],
  ])(
    "%s",
    async (_, answer, expected, prepare?: (directory: string) => Promise<void>) => {
      const { directory, at } = await generated({ components: { panel: { type: "sidebar" } } });
      await prepare?.(directory);
      // A drifted project skips the runtime checks, which this test does not need.
      await writeFile(at("src/generated/fixtures.ts"), "export {};\n");
      expect(await auditSays(directory, answer)).toMatchObject({ id: "dependencies", ...expected });
    },
    timeoutMs,
  );
});

describe("the cron trigger of a Worker", () => {
  it.each([
    ['["*/5 * * * *"]', undefined],
    ['["* * * * *"]', undefined],
    // A trigger at another time adds a check. It delays no job.
    ['["*/5 * * * *", "3 4 * * *"]', undefined],
    ['["*/2 * * * *"]', undefined],
    ['["*/5 * 1-31 */1 1-7"]', undefined],
    ['["*/10 * * * *"]', "jobs.often (every 5 minutes)"],
    // The comment holds the trigger that the job needs.
    [
      '[\n  # "*/5 * * * *",\n  "0 3 * * *", # once a day\n]',
      "jobs.often (every 5 minutes) and jobs.hourly (every hour)",
    ],
    ['["0,15,30,45 * * * *"]', "jobs.often (every 5 minutes)"],
    ['["*/15 * * * *"]', "jobs.often (every 5 minutes)"],
    ['["0,4,10,14,20,24,30,34,40,44,50,54 * * * *"]', "jobs.often (every 5 minutes)"],
    ['["0 * * * *"]', "jobs.often (every 5 minutes)"],
    ['["0 3 * * *"]', "jobs.often (every 5 minutes) and jobs.hourly (every hour)"],
    [
      '["0 3 * * 1"]',
      "jobs.often (every 5 minutes) and jobs.hourly (every hour) and jobs.daily (every day)",
    ],
  ])(
    "%s keeps each period or fails with the trigger that does",
    async (crons, unkept) => {
      const { directory, at } = await generated({
        runtime: "worker",
        store: "d1",
        jobs: {
          often: { every: "5 minutes" },
          hourly: { every: "hour" },
          daily: { every: "day" },
          manual: {},
        },
      });
      const wrangler = readFileSync(at("wrangler.toml"), "utf8");
      expect(wrangler).toContain('crons = ["*/5 * * * *"]');
      await writeFile(
        at("wrangler.toml"),
        wrangler
          .replace('["*/5 * * * *"]', crons)
          .replace(/0{8}-0{4}-0{4}-0{4}-0{12}/, crypto.randomUUID()),
      );
      await writeFile(at("src/generated/fixtures.ts"), "export {};\n");
      const { checks } = await checkAddonReadiness({ directory, audit: false, planted: false });
      expect(checks.find(({ id }) => id === "deployment")?.message).toBe(
        unkept
          ? `Before deployment, set crons = ["*/5 * * * *"] in wrangler.toml, because the trigger there does not keep the period of ${unkept}.`
          : "The deployment files keep secrets out of the repository.",
      );
    },
    timeoutMs,
  );
});

describe("the advice for the triggers in wrangler.toml", () => {
  const jobs = { often: { every: "5 minutes" }, manual: {} };
  const kept = '[triggers]\ncrons = ["*/5 * * * *"]\n';
  const daily = 'crons = ["0 3 * * *"]\n';
  const set = 'set crons = ["*/5 * * * *"] in wrangler.toml, because';
  it.each([
    ["accepts a trigger that keeps the period", kept, undefined],
    [
      "judges the top level without the triggers of an environment",
      `[triggers]\n${daily}[env.staging.triggers]\ncrons = ["*/5 * * * *"]\n`,
      `${set} the trigger there does not keep the period of jobs.often (every 5 minutes)`,
    ],
    [
      "judges an environment without the triggers of the top level",
      `${kept}[env.staging.triggers]\n${daily}`,
      `${set} the trigger in [env.staging.triggers] does not keep the period of jobs.often (every 5 minutes)`,
    ],
    [
      "asks for a trigger when only an environment has one",
      kept.replace("triggers", "env.staging.triggers"),
      "add the cron trigger to wrangler.toml",
    ],
    [
      "says that it cannot read a trigger with names",
      kept.replace("*/5 * * * *", "*/5 * * * MON-SUN"),
      `${set} this check cannot read the trigger "*/5 * * * MON-SUN" there`,
    ],
  ])("%s", (_, wrangler, advice) => {
    expect(cronAdvice(wrangler, { jobs })).toBe(advice);
    expect(cronAdvice(wrangler, { jobs: { manual: {} } })).toBeUndefined();
  });

  it("asks for a trigger of each minute only for a job that runs each minute", async () => {
    const often = { watch: { every: "minute" }, ...jobs };
    const each = 'crons = ["* * * * *"]';
    expect(cronAdvice(kept, { jobs: often })).toBe(
      `set ${each} in wrangler.toml, because the trigger there does not keep the period of jobs.watch (every minute)`,
    );
    expect(cronAdvice(`[triggers]\n${each}\n`, { jobs: often })).toBeUndefined();
    const { at } = await generated({ runtime: "worker", store: "d1", jobs: often });
    expect(readFileSync(at("wrangler.toml"), "utf8")).toContain(each);
  });

  it("counts the hourly job that the SDK runs for a projection", () => {
    const projections = { entries: { source: "timeEntries", running: false } };
    expect(cronAdvice("", { projections })).toBe("add the cron trigger to wrangler.toml");
    expect(cronAdvice(kept, { projections })).toBeUndefined();
    expect(cronAdvice(`[triggers]\n${daily}`, { projections })).toBe(
      `${set} the trigger there does not keep the period of projections.entries (every hour)`,
    );
  });

  it("asks for a trigger on each day when the installation starts a job", () => {
    // The SDK tries a failed set-up again when a trigger fires, at most a day later.
    const spec = { jobs: { setup: {} }, lifecycle: { installed: { start: "setup" } } };
    expect(cronAdvice("", spec)).toBe("add the cron trigger to wrangler.toml");
    expect(cronAdvice("[triggers]\ncrons = []\n", spec)).toBe(
      `${set} the trigger there does not keep the period of lifecycle.installed (every day)`,
    );
    expect(cronAdvice(`[triggers]\n${daily}`, spec)).toBeUndefined();
  });
});

describe("a resource that the code passes to a helper", () => {
  const helpers = `import type { Context } from "../generated/context.js";
type Clockify = Context["jobs.count"]["clockify"];
type Tasks = Clockify["tasks"];
export const budgetsOf = async (projectId: string, tasks: Tasks) => tasks.list({ projectId });
export async function shaped(tasks: { list(request: { projectId: string }): Promise<unknown> }) {
  return tasks.list({ projectId: "p" });
}
export const destructured = ({ list }: Tasks) => list({ projectId: "p" });
export const outer = (projectId: string, resource: Tasks) => budgetsOf(projectId, resource);
export class Budgets {
  constructor(tasks: Tasks) {
    void tasks.list({ projectId: "p" });
  }
}
type Read = (tasks: Tasks) => Promise<unknown>;
export const aliased: Read = async (tasks) => tasks.list({ projectId: "p" });
export function overloaded(tasks: Tasks): Promise<unknown>;
export function overloaded(tasks: Tasks, projectId: string): Promise<unknown>;
export function overloaded(tasks: Tasks, projectId = "p"): Promise<unknown> {
  return tasks.list({ projectId });
}
export const api: { read: Read } = { read: async (tasks) => tasks.list({ projectId: "p" }) };
export const literal = (tasks: Tasks) => tasks["list"]({ projectId: "p" });
export const whole = (client: { tasks: { list(request: { projectId: string }): Promise<unknown> } }) =>
  client.tasks.list({ projectId: "p" });
interface Shape {
  tasks: { list(request: { projectId: string }): Promise<unknown> };
}
export const context = (ctx: { clockify: Shape }) => ctx.clockify.tasks.list({ projectId: "p" });
export const contextOf = ({ clockify }: { clockify: Shape }) => clockify.tasks.list({ projectId: "p" });
export const nested = ({ clockify: { tasks } }: { clockify: Shape }) => tasks.list({ projectId: "p" });
export class Kept {
  constructor(private readonly client: Shape) {}
  go() {
    return this.client.tasks.list({ projectId: "p" });
  }
}
export const typedInside = (deps: { client: Clockify }) => deps.client.tasks.list({ projectId: "p" });
export const hidden = (deps: { client: Shape }) => deps.client.tasks.list({ projectId: "p" });
export const operation = (one: { list: Tasks["list"] }) => one.list({ projectId: "p" });
export const operationOnly = ({ list }: { list: Tasks["list"] }) => list({ projectId: "p" });
interface Lister {
  list(request: object): Promise<unknown>;
}
export const count = (one: Lister) => one.list({});
export async function chain(one: Lister, next?: Lister): Promise<void> {
  await one.list({});
  if (next) await chain(next);
}
export const shapedDeps = (deps: { source: { list(request: { projectId: string }): Promise<unknown> } }) =>
  deps.source.list({ projectId: "p" });
export const renamed = (deps: { source: Tasks }) => deps.source.list({ projectId: "p" });
export const spread = (...all: Tasks[]) => all.map((one) => one.list({ projectId: "p" }));
`;
  async function findings(body: string, uses = ["tasks.list"]) {
    const { directory, at } = await generated({ jobs: { count: { uses } } });
    await mkdir(at("src/lib"), { recursive: true });
    await writeFile(at("src/lib/tasks.ts"), helpers);
    await writeFile(
      at("src/handlers/jobs.count.ts"),
      `import type { JobHandler } from "../generated/handlers.js";
import * as lib from "../lib/tasks.js";
const handler: JobHandler<"jobs.count"> = async ({ clockify }) => {
  ${body}
};
export default handler;
`,
    );
    const report = await checkAddonScopes({ directory });
    if (!report) throw new Error("The check did not run.");
    // These functions read the first page only, which is a finding of its own.
    const followed = report.findings.filter(({ code }) => code !== "E_FIRST_PAGE");
    return followed.map(({ code, message }) => `${code} ${message}`);
  }

  it.each([
    ["as an argument", 'await lib.budgetsOf("p", clockify.tasks);'],
    ["through a variable", 'const tasks = clockify.tasks; await lib.budgetsOf("p", tasks);'],
    ["for a parameter typed by shape", "await lib.shaped(clockify.tasks);"],
    ["for a destructured parameter", "await lib.destructured(clockify.tasks);"],
    ["through two helpers", 'await lib.outer("p", clockify.tasks);'],
    ["to a constructor", "void new lib.Budgets(clockify.tasks);"],
    [
      "to a function that the handler defines before the call",
      'const read = (tasks: typeof clockify.tasks) => tasks.list({ projectId: "p" }); await read(clockify.tasks);',
    ],
    ["to a function typed by a type alias", "await lib.aliased(clockify.tasks);"],
    ["to an overloaded function", "await lib.overloaded(clockify.tasks);"],
    ["to a method of an object typed by a type", "await lib.api.read(clockify.tasks);"],
    ["to a function that uses a literal key", "await lib.literal(clockify.tasks);"],
    ["with a literal key", 'await clockify["tasks"]["list"]({ projectId: "p" });'],
    [
      "through a variable typed by shape",
      'const one: { list(request: { projectId: string }): Promise<unknown> } = clockify.tasks; await one.list({ projectId: "p" });',
    ],
    ["with the whole client typed by shape", "await lib.whole(clockify);"],
    ["with a context typed by shape", "await lib.context({ clockify });"],
    ["with a destructured context typed by shape", "await lib.contextOf({ clockify });"],
    ["with the client in a pattern typed by shape", "await lib.nested({ clockify });"],
    ["with a class that keeps the client", "await new lib.Kept(clockify).go();"],
    [
      "when an object holds only the operation",
      "await lib.operation({ list: clockify.tasks.list });",
    ],
    [
      "when a destructured object holds only the operation",
      "await lib.operationOnly({ list: clockify.tasks.list });",
    ],
    [
      "when a constant holds only the operation",
      'const one = { list: clockify.tasks.list }; await one.list({ projectId: "p" });',
    ],
  ])(
    "counts as a call of its operation %s",
    async (_, body) => {
      expect(await findings(body)).toEqual([]);
    },
    timeoutMs,
  );

  it(
    "counts both sides of a condition",
    async () => {
      const body =
        "await lib.count(clockify.tags); await lib.count(Date.length > 1 ? clockify.tags : clockify.clients);";
      expect(await findings(body, ["clients.list", "tags.list"])).toEqual([]);
    },
    timeoutMs,
  );

  it.each([
    [
      "by a cast in the call",
      "lib.count(clockify.tags as never); lib.count((clockify as any).clients);",
    ],
    [
      "by a cast before the call",
      "await lib.count(clockify.tags); const other = (clockify as any).clients; await lib.count(other);",
    ],
    [
      "by a function that calls itself",
      "await lib.chain(clockify.tags, (clockify as any).clients);",
    ],
  ])(
    "reports the operation of a resource that the spec does not list, passed %s",
    async (_, body) => {
      const both = await findings(body, ["tags.list"]);
      expect(both.map((line) => line.split(" ").slice(0, 4).join(" "))).toEqual([
        "E_CALL_UNDECLARED jobs.count calls clients.list",
        "E_SCOPE_MISSING The manifest does",
      ]);
    },
    timeoutMs,
  );

  const way =
    "Write the resource by its name in a direct call of the function, as in budgetsOf(project, ctx.clockify.tasks), or pass ctx.clockify and call ctx.clockify.<resource>.<operation>.";
  it.each([
    [
      "from a loop",
      "for (const one of [clockify.tags, clockify.clients]) await lib.count(one);",
      ["tags.list", "clients.list"],
    ],
    [
      "from a function, beside one with a name",
      "const pick = () => clockify.clients; await lib.count(clockify.tags); await lib.count(pick());",
      ["tags.list", "clients.list"],
    ],
    [
      "of the type any, beside one with a name",
      "await lib.count(clockify.tags); for (const one of [(clockify as any).clients]) await lib.count(one);",
      ["tags.list"],
    ],
  ])(
    "names the call that passes a resource %s, because the check cannot see which one it is",
    async (_, body, uses) => {
      expect(await findings(body, uses)).toEqual([
        `E_CALL_UNFOLLOWED jobs.count passes a Clockify resource at src/handlers/jobs.count.ts:4, and the check cannot see which resource it is. ${way}`,
      ]);
    },
    timeoutMs,
  );

  it.each([
    [
      "in an object typed by shape",
      "await lib.shapedDeps({ source: clockify.tasks });",
      "tasks.list",
    ],
    [
      "in a second assignment",
      "let one: { list(request: object): Promise<unknown> } = clockify.tags; one = clockify.clients; await one.list({});",
      "clients.list",
    ],
  ])(
    "names the place where a resource leaves its sight %s, and only for an operation that no call shows",
    async (_, body, operation) => {
      const uses = operation === "clients.list" ? ["tags.list", operation] : [operation];
      expect(await findings(body, uses)).toEqual([
        `E_CALL_UNFOLLOWED jobs.count hands on ctx.clockify.${operation.split(".")[0]} at src/handlers/jobs.count.ts:4 where the check cannot follow it, so it cannot see whether the code calls ${operation}. ${way} If nothing calls ${operation}, remove it from uses.`,
      ]);
    },
    timeoutMs,
  );

  it(
    "names the place where the whole client goes behind a type of the project, also when uses lists nothing there",
    async () => {
      const body = "await lib.hidden({ client: clockify });";
      const said =
        "E_CALL_UNFOLLOWED jobs.count hands on ctx.clockify at src/handlers/jobs.count.ts:4 to a place whose type says only its shape, so the check cannot see which operations run there. Give the place the type of ctx.clockify, or pass ctx.clockify to the function itself.";
      expect(await findings(body)).toEqual([said]);
      const other = `await lib.whole(clockify); ${body}`;
      expect(await findings(other)).toEqual([said]);
      expect(await findings("await lib.typedInside({ client: clockify });")).toEqual([]);
      expect(await findings("await lib.context({ clockify });", ["tags.list"])).toEqual([
        expect.stringMatching(/^E_CALL_UNDECLARED jobs\.count calls tasks\.list /),
        expect.stringMatching(/^E_OPERATION_UNUSED jobs\.count lists tags\.list /),
        expect.stringMatching(/^E_SCOPE_/),
        expect.stringMatching(/^E_SCOPE_/),
      ]);
    },
    timeoutMs,
  );

  it(
    "does not advise to remove an operation that a computed name can call",
    async () => {
      const codes = await findings(
        'const name = String(clockify.workspaceId) as "list"; await clockify.tags[name]({});',
        ["tags.list"],
      );
      expect(codes.map((line) => line.split(" ")[0])).toEqual(["E_CALL_DYNAMIC"]);
    },
    timeoutMs,
  );

  it.each([
    ["under another name", "await lib.renamed({ source: clockify.tasks });", "52"],
    ["in a rest parameter", "lib.spread(clockify.tasks);", "53"],
  ])(
    "says that it cannot follow a resource %s, and does not advise to remove the operation",
    async (_, body, line) => {
      expect(await findings(body)).toEqual([
        `E_CALL_UNFOLLOWED jobs.count uses list of a Clockify resource at src/lib/tasks.ts:${line}, and the check cannot see which resource it is. ${way}`,
      ]);
    },
    timeoutMs,
  );
});
