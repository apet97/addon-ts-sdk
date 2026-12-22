import { spawnSync } from "node:child_process";
import { globSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import ts from "typescript";
import { expect, it, onTestFinished } from "vitest";
import { once } from "../src/shared/once";

it("loads a module once, and again after a load that failed", async () => {
  let loads = 0;
  const load = once(async () => {
    if (++loads === 1) throw new Error("too many open files");
    return { loads };
  });
  await expect(load()).rejects.toThrow("too many open files");
  const [first, second] = await Promise.all([load(), load()]);
  expect(second).toBe(first);
  expect(await load()).toEqual({ loads: 2 });
});

/** Where the kit loads a module in another way: before the first request, or before the clock of the harness starts. */
const BEFORE = {
  "runtime/node.ts": ['"pg"', '"../stores/sqlite.js"'],
  "testing/invariants.ts": ["name", "name"],
  "testing/outside.ts": ["name"],
};

it("keeps each module that a request needs, so that the harness can load it before its clock starts", () => {
  const others: Record<string, string[]> = {};
  let kept = 0;
  for (const path of globSync("**/*.ts", { cwd: "src" })) {
    const file = ts.createSourceFile(path, readFileSync(join("src", path), "utf8"), 99, true);
    const visit = (node: ts.Node, inOnce: boolean) => {
      const called = ts.isCallExpression(node) ? node.expression : undefined;
      if (called?.kind === ts.SyntaxKind.ImportKeyword) {
        if (inOnce) kept++;
        else (others[path] ??= []).push((node as ts.CallExpression).arguments[0]!.getText());
      }
      const inside = inOnce || called?.getText() === "once";
      ts.forEachChild(node, (child) => visit(child, inside));
    };
    visit(file, false);
  }
  expect(others).toEqual(BEFORE);
  expect(kept).toBeGreaterThan(20);
});

const REQUESTS = 10;
const MARK = "The add-on works from here.\n";

it(
  "asks the loader for nothing while an add-on works, so a slow loader ends no deadline",
  { timeout: 60_000 },
  () => {
    const directory = mkdtempSync(join(tmpdir(), "once-"));
    onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
    const questions = join(directory, "questions.txt");
    // A hook of the loader gets a question for each import(), also for a module that is loaded already. It answers from
    // another thread, which the clock of the harness cannot see, and here as slowly as on a busy computer.
    const hook = `
    import { appendFileSync } from "node:fs";
    export async function resolve(specifier, context, next) {
      appendFileSync(${JSON.stringify(questions)}, specifier + " from " + context.parentURL + "\\n");
      // The parts of a package name each other by path. Without a wait for them, the load at the start stays short.
      if (!/^(?:[./]|file:)/.test(specifier)) await new Promise((resolve) => setTimeout(resolve, 200));
      return next(specifier, context);
    }`;
    const source = (path: string) => JSON.stringify(resolve("src", path));
    const script = `
    const { appendFileSync } = require("node:fs");
    const { register } = require("node:module");
    const { currentRecord, defineAddon, job, json, listAll, webhook } = require(${source("define/index.ts")});
    const { checkInvariants, formatInvariantReport } = require(${source("testing/index.ts")});
    const { bareWorld } = require(${JSON.stringify(resolve("tests/bare-world.ts"))});
    let deliveries = 0;
    // The virtual time that passes while the add-on works. runSchedules lets an hour pass before it starts the jobs.
    let passed = 0;
    const working = async (clock, work) => {
      const began = clock.now();
      const result = await work();
      passed += clock.now() - began;
      return result;
    };
    const addon = defineAddon({
      key: "asking",
      name: "Asking",
      baseUrl: "https://asking.example",
      store: "sqlite",
      actions: (action) => ({
        tags: action({
          uses: ["tags.list"],
          handler: async (ctx) => json({ count: (await listAll(ctx.clockify.tags.list)).length }),
        }),
      }),
      webhooks: {
        entries: webhook({
          events: "TIME_ENTRY_UPDATED",
          uses: ["timeEntries.get"],
          handler: async (ctx) => {
            await currentRecord(ctx, () => ctx.clockify.timeEntries.get({ timeEntryId: ctx.payload.id }));
          },
        }),
      },
      jobs: {
        count: job({
          every: "hour",
          concurrency: "one-per-job",
          uses: ["tags.list"],
          run: (ctx) =>
            working(ctx, async () => {
              for (let count = 0; count < ${REQUESTS}; count++) await ctx.clockify.tags.list();
              return "done";
            }),
        }),
      },
    });
    register("data:text/javascript," + ${JSON.stringify(encodeURIComponent(hook))});
    checkInvariants({
      ...bareWorld,
      addon,
      invariants: [],
      runs: 1,
      length: 1,
      steps: [
        {
          name: "requests and deliveries",
          async run(world) {
            appendFileSync(${JSON.stringify(questions)}, ${JSON.stringify(MARK)});
            const entries = world.clock.url + "/workspaces/" + world.workspaceId + "/time-entries";
            const send = async (url, method, body) => {
              const response = await world.userFetch()(url, {
                method,
                headers: { "x-api-key": "local", "content-type": "application/json" },
                body: JSON.stringify(body),
              });
              if (!response.ok) throw new Error(method + " returned " + response.status);
              return response.json();
            };
            const entry = { start: "2026-01-05T08:00:00Z", end: "2026-01-05T09:00:00Z" };
            const { id } = await send(entries, "POST", entry);
            await working(world, async () => {
              for (let count = 0; count < ${REQUESTS}; count++) {
                const { ok, status } = await world.action("/actions/tags");
                if (!ok) throw new Error("The action returned " + status);
                await send(entries + "/" + id, "PUT", { ...entry, description: "Change " + count });
              }
            });
            const [{ status }] = await world.runSchedules();
            if (status !== "succeeded") throw new Error("The job " + status);
            deliveries = world.clock.events.length;
          },
        },
      ],
    }).then((report) =>
      console.log(JSON.stringify({ report: formatInvariantReport(report), deliveries, passed })));`;
    const run = spawnSync(
      process.execPath,
      ["--import", "tsx", "--input-type=commonjs", "--eval", script],
      { encoding: "utf8" },
    );
    expect(run.status, run.stderr).toBe(0);
    const { report, deliveries, passed } = JSON.parse(run.stdout.trim().split("\n").at(-1)!) as {
      report: string;
      deliveries: number;
      passed: number;
    };
    expect(report).toMatch(/^All invariants held/);
    expect(deliveries).toBeGreaterThanOrEqual(REQUESTS);
    // The add-on waits for nothing here, and the shortest deadline of a request is 30 s.
    expect(passed).toBeLessThan(30_000);
    const [before, during] = readFileSync(questions, "utf8").split(MARK);
    expect(before!.split("\n").length).toBeGreaterThan(5);
    expect(during).toBe("");
  },
);
