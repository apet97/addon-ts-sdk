import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { format } from "prettier";
import ts from "typescript";
import {
  approveAddon,
  checkAddonReadiness,
  checkAddonScopes,
  generateApprovedAddon,
  generateFromSpec,
  proposeAddon,
  startAddonRequest,
  verifyAddon,
} from "create-clockify-addon";
import { helperExamples } from "../../create-clockify-addon/src/compile.mjs";
import { compilerHost } from "../../create-clockify-addon/src/compiler-host.mjs";
import { helperOperations } from "../../create-clockify-addon/src/scopes.mjs";

// One test hides a package export from the creator, to stand for a package that does not export it.
const hidden = vi.hoisted(() => ({ module: "" }));
vi.mock("node:module", async (importOriginal) => {
  const module = await importOriginal<typeof import("node:module")>();
  return {
    ...module,
    createRequire(base: string | URL) {
      const load = module.createRequire(base);
      const resolveModule = (name: string) => {
        if (name === hidden.module)
          throw Object.assign(new Error(`${name} is not exported`), {
            code: "ERR_PACKAGE_PATH_NOT_EXPORTED",
          });
        return load.resolve(name);
      };
      return Object.assign((name: string) => load(name) as unknown, { resolve: resolveModule });
    },
  };
});

const kit = resolve(import.meta.dirname, "..");
const sdkManifest = "@apet97/clockify115-sdk/helper-operations.json";
const entryList = "timeEntries.listForUser";

// Each test type-checks a generated project in a child process, which a loaded machine slows several times over.
const timeoutMs = 300_000;
const view = "components.hours.views.week";

/** A new add-on from these spec fields, with these handler files in place of their generated stubs. */
async function project(fields: object, handlers: Readonly<Record<string, string>> = {}) {
  const directory = await mkdtemp(join(tmpdir(), "creator-helpers-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  await generateFromSpec({
    directory,
    spec: {
      specVersion: 2,
      key: "week-hours",
      name: "Week hours",
      runtime: "node",
      store: "sqlite",
      ...fields,
    },
  });
  await symlink(
    resolve(import.meta.dirname, "../../node_modules"),
    join(directory, "node_modules"),
    "junction",
  );
  for (const [id, source] of Object.entries(handlers))
    await writeFile(join(directory, `src/handlers/${id}.ts`), source);
  return directory;
}

/** A new add-on with one view that declares `uses`. Without a handler, the view keeps its generated stub. */
const addon = (uses: readonly string[], handler?: string) =>
  project(
    { components: { hours: { type: "sidebar", views: { week: { uses } } } } },
    handler === undefined ? {} : { [view]: handler },
  );

/** The project's own `npm run verify:fast`: the type check, then `create-clockify-addon --check`. */
const verify = (directory: string) =>
  spawnSync("npm", ["run", "--silent", "verify:fast"], { cwd: directory, encoding: "utf8" });

/** One of the project's npm scripts, with its output. */
const script = (directory: string, name: string) => {
  // Prettier and ESLint colour their output when CI is set. The assertions read the plain text.
  const result = spawnSync("npm", ["run", "--silent", name], {
    cwd: directory,
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: undefined },
  });
  return { status: result.status, output: result.stdout + result.stderr };
};

const findings = async (directory: string) =>
  (await checkAddonScopes({ directory })).findings.map(({ code, item }) => [code, item]);

const handler = (imports: string, body: string) => `${imports}
import type { ViewHandler } from "../generated/handlers.js";

const handler: ViewHandler<"${view}"> = async (ctx) => {
  const week = dayWindow("2026-01-05", "2026-01-11", "UTC");
  let hours = 0;
${body}
  return json({ hours });
};
export default handler;
`;

const define = (...names: string[]) =>
  `import { ${["dayWindow", "entryHours", "json", ...names].join(", ")} } from "@apet97/clockify-addon-sdk/define";`;

const withKitHelper = (options: string) =>
  handler(
    define("timeEntriesIn"),
    `  for await (const entry of timeEntriesIn(ctx.clockify, week${options})) hours += entryHours(entry);`,
  );

const withSdkHelper = handler(
  `${define()}\nimport { entriesStartingIn } from "@apet97/clockify115-sdk/dates";`,
  `  for await (const entry of entriesStartingIn(ctx.clockify.timeEntries, ctx.userId, week))
    hours += entryHours(entry);`,
);

describe("operations that a kit or SDK helper calls", () => {
  it(
    "counts timeEntries.listForUser as used when the handler reads entries with timeEntriesIn",
    async () => {
      const directory = await addon(
        ["timeEntries.listForUser"],
        withKitHelper(', { userId: ctx.userId, types: ["REGULAR"] }'),
      );
      const result = verify(directory);
      expect(result.status, result.stdout + result.stderr).toBe(0);
      const report = await checkAddonScopes({ directory });
      expect(report.findings).toEqual([]);
      expect(report.slots[view].calls).toEqual(["timeEntries.listForUser"]);
      expect(report.scopes.required).toEqual(["TIME_ENTRY_READ"]);
    },
    timeoutMs,
  );

  it(
    "counts timeEntries.listForUser as used when the handler reads entries with entriesStartingIn",
    async () => {
      const directory = await addon(["timeEntries.listForUser"], withSdkHelper);
      const result = verify(directory);
      expect(result.status, result.stdout + result.stderr).toBe(0);
      expect(await findings(directory)).toEqual([]);
    },
    timeoutMs,
  );

  it(
    "counts an operation that a helper may call as used when the spec lists it, and does not ask for it otherwise",
    async () => {
      // Without userId or userIds, timeEntriesIn reads the users first.
      const everyone = await addon(
        ["timeEntries.listForUser", "users.list"],
        withKitHelper(', { types: "all" }'),
      );
      const report = await checkAddonScopes({ directory: everyone });
      expect(report.findings).toEqual([]);
      expect(report.scopes.required).toEqual(["TIME_ENTRY_READ", "USER_READ"]);
    },
    timeoutMs,
  );

  it(
    "still reports an operation in uses that neither the code nor a called helper uses",
    async () => {
      // entriesStartingIn never reads users, and the kit helper without the SDK call reads no entries.
      const unused = await addon(["timeEntries.listForUser", "users.list"], withSdkHelper);
      expect(await findings(unused)).toEqual([
        ["E_OPERATION_UNUSED", view],
        ["E_SCOPE_UNUSED", "USER_READ"],
      ]);
      const none = await addon(["timeEntries.listForUser"], handler(define(), ""));
      expect(await findings(none)).toEqual([
        ["E_OPERATION_UNUSED", view],
        ["E_SCOPE_UNUSED", "TIME_ENTRY_READ"],
      ]);
    },
    timeoutMs,
  );
});

describe("the format of a generated project", () => {
  it(
    "fails verify on a badly formatted handler, names npm run format, and passes after it",
    async () => {
      // This handler is correct, but Prettier wraps its long import line.
      const source = withKitHelper(', { userId: ctx.userId, types: ["REGULAR"] }');
      const directory = await addon([entryList], source);
      const failed = script(directory, "verify");
      expect(failed.status).not.toBe(0);
      expect(failed.output).toContain(`[warn] src/handlers/${view}.ts`);
      expect(failed.output).toContain("npm run format");

      expect(script(directory, "format")).toMatchObject({ status: 0 });
      expect(await readFile(join(directory, `src/handlers/${view}.ts`), "utf8")).toBe(
        await format(source, { parser: "typescript" }),
      );
      expect(script(directory, "format:check")).toMatchObject({ status: 0 });
      const passed = script(directory, "verify");
      expect(passed.status, passed.output).toBe(0);
    },
    timeoutMs,
  );
});

describe("temporary folders in a generated project", () => {
  it(
    "passes the format check and lint when a killed run left its folder behind",
    async () => {
      const directory = await addon(
        [entryList],
        await format(withKitHelper(', { userId: ctx.userId, types: ["REGULAR"] }'), {
          parser: "typescript",
        }),
      );
      // A killed --workflow verify and a killed planted-bug test each leave a folder of TypeScript files in the
      // project root. Neither Prettier nor ESLint accepts this file.
      for (const folder of [".workflow-invariants-Ab12Cd", `.planted-${crypto.randomUUID()}`]) {
        await mkdir(join(directory, folder, "src"), { recursive: true });
        await writeFile(join(directory, folder, "src/left.ts"), "const   unused = 1\n");
      }
      const checked = script(directory, "format:check");
      expect(checked.status, checked.output).toBe(0);
      const linted = script(directory, "lint");
      expect(linted.status, linted.output).toBe(0);
      const ignored = (await readFile(join(directory, ".gitignore"), "utf8")).split("\n");
      expect(ignored).toEqual(expect.arrayContaining([".workflow-invariants-*/", ".planted-*/"]));
    },
    timeoutMs,
  );
});

describe("the Stop hook of a generated project", () => {
  it(
    "formats the project, then reports a lint error on stderr with exit code 2",
    async () => {
      // This handler passes the type check. Prettier wraps its long import line, and ESLint rejects the unused variable.
      const source = withKitHelper(', { userId: ctx.userId, types: ["REGULAR"] }').replace(
        "  let hours = 0;\n",
        "  let hours = 0;\n  const unused = 1;\n",
      );
      expect(source).toContain("const unused = 1;");
      const directory = await addon([entryList], source);
      const file = join(directory, `src/handlers/${view}.ts`);
      const settings = JSON.parse(await readFile(join(directory, ".claude/settings.json"), "utf8"));
      const { command } = settings.hooks.Stop[0].hooks[0] as { command: string };
      const stop = () => spawnSync("sh", ["-c", command], { cwd: directory, encoding: "utf8" });

      const blocked = stop();
      expect(blocked.status, blocked.stderr).toBe(2);
      expect(blocked.stdout).toBe("");
      expect(blocked.stderr).toContain(`src/handlers/${view}.ts`);
      expect(blocked.stderr).toContain("@typescript-eslint/no-unused-vars");
      const formatted = await format(source, { parser: "typescript" });
      expect(formatted).not.toBe(source);
      expect(await readFile(file, "utf8")).toBe(formatted);

      await writeFile(file, formatted.replace("  const unused = 1;\n", ""));
      expect(stop()).toMatchObject({ status: 0, stdout: "" });
    },
    timeoutMs,
  );
});

describe("the kit's helper-operations.json", () => {
  it("lists each helper of define that calls Clockify, with what it always calls and what it may call", () => {
    // From the helpers' own documentation in src/define: timeEntriesIn reads users only without userId or userIds.
    const expected = {
      package: "@apet97/clockify-addon-sdk",
      helpers: {
        deliveredEntry: { uses: ["timeEntries.get"] },
        projectManagers: { uses: ["users.list"] },
        projectNames: { uses: ["projects.list"] },
        stopTimer: { uses: [entryList, "timeEntries.updateForUser"] },
        teamManagers: { uses: ["users.findUserTeamManagers", "users.list"] },
        timeEntriesIn: { uses: [entryList], mayUse: ["users.list"] },
        userNames: { uses: ["users.list"] },
        viewerCalendar: { uses: ["users.getCurrentUser"] },
        workspaceCurrency: { uses: ["workspaces.get"] },
      },
    };
    expect(helperOperations({ directory: kit, entry: "src/define/index.ts" })).toEqual(expected);
    expect(JSON.parse(readFileSync(join(kit, "helper-operations.json"), "utf8"))).toEqual(expected);
  }, 60_000);
});

describe("a direct call of an operation whose time window Clockify reads on the caller's clock", () => {
  const direct = (request: string, above = "", call = "await ctx.clockify") =>
    handler(
      define(),
      `${above}  const entries = ${call}.timeEntries.listForUser(${request});
  for (const entry of entries) hours += entryHours(entry);`,
    );
  const window = "{ userId: ctx.userId, start: week.start, end: week.end }";
  /** The file and line of the direct call in a handler. */
  const place = (source: string) =>
    `src/handlers/${view}.ts:${source.split("\n").findIndex((line) => line.includes(".listForUser(")) + 1}`;

  it(
    "rejects a call that sends start and end, and names the place, the cause and the helpers",
    async () => {
      const source = direct(window);
      const directory = await addon([entryList], source);
      const report = await checkAddonScopes({ directory });
      expect(report.ok).toBe(false);
      expect(report.findings).toEqual([
        expect.objectContaining({
          code: "E_RAW_TIME_WINDOW",
          item: view,
          operation: entryList,
          at: place(source),
        }),
      ]);
      const { message } = report.findings[0]!;
      expect(message).toContain(place(source));
      expect(message).toContain("wall-clock time in the caller's time zone");
      expect(message).toContain("installing user's offset");
      // The helpers come from the manifests: the kit's helper that uses the operation, then the SDK's own list.
      const sdkHelpers = JSON.parse(
        readFileSync(createRequire(import.meta.url).resolve(sdkManifest), "utf8"),
      ).wallClockWindows[entryList].helpers as string[];
      expect(sdkHelpers).toContain("entriesStartingIn");
      for (const name of ["timeEntriesIn", ...sdkHelpers]) expect(message).toContain(name);
      expect(message).toContain(
        "They differ on running timers: timeEntriesIn skips them unless you pass running: true, and entriesInPeriod and entriesStartingIn yield them with end null.",
      );
      const result = verify(directory);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(`E_RAW_TIME_WINDOW ${message}`);
    },
    timeoutMs,
  );

  it(
    "accepts a call whose request is an object literal without start, end and spread",
    async () => {
      const directory = await addon([entryList], direct('{ userId: ctx.userId, "page-size": 50 }'));
      const result = verify(directory);
      expect(result.status, result.stdout + result.stderr).toBe(0);
      expect(await findings(directory)).toEqual([]);
    },
    timeoutMs,
  );

  it(
    "accepts the paging forms and request options when the request sends no start or end",
    async () => {
      const sum = "\n  for (const entry of entries) hours += entryHours(entry);";
      for (const source of [
        // The kit's listAll and the SDK's pagers get the operation as a value, and the request after it.
        handler(
          define("listAll"),
          `  const entries = await listAll(ctx.clockify.timeEntries.listForUser, { userId: ctx.userId });${sum}`,
        ),
        handler(
          `${define()}\nimport { iterAll } from "@apet97/clockify115-sdk/iter";`,
          `  for await (const entry of iterAll(ctx.clockify.timeEntries.listForUser, { userId: ctx.userId }))
    hours += entryHours(entry);`,
        ),
        // A second argument holds request options, not the request.
        direct("{ userId: ctx.userId }, { timeoutInSeconds: 5 }"),
        // A spread adds the keys of its type, and this type has neither start nor end.
        direct("{ ...page, userId: ctx.userId }", '  const page = { page: 1, "page-size": 50 };\n'),
      ]) {
        const directory = await addon([entryList], source);
        const result = verify(directory);
        expect(result.status, source + result.stdout + result.stderr).toBe(0);
        expect(await findings(directory)).toEqual([]);
      }
    },
    timeoutMs * 2,
  );

  it(
    "rejects a raw window that goes through a pager or a spread",
    async () => {
      for (const source of [
        handler(
          define("listAll"),
          `  const entries = await listAll(ctx.clockify.timeEntries.listForUser, { userId: ctx.userId, start: week.start, end: week.end });
  for (const entry of entries) hours += entryHours(entry);`,
        ),
        direct("{ userId: ctx.userId, ...week }"),
      ]) {
        const report = await checkAddonScopes({ directory: await addon([entryList], source) });
        expect(report.findings.map(({ code }) => code)).toEqual(["E_RAW_TIME_WINDOW"]);
        expect(report.findings[0]?.message).not.toContain("object literal without them");
      }
    },
    timeoutMs,
  );

  it(
    "rejects a call when the request does not show what it sends",
    async () => {
      for (const source of [
        direct("{ userId: ctx.userId, ...(week as object) }"),
        direct("request", "  const request = { userId: ctx.userId };\n"),
        direct('{ userId: ctx.userId, ["start"]: week.start }'),
      ]) {
        const report = await checkAddonScopes({ directory: await addon([entryList], source) });
        expect(report.findings.map(({ code, at }) => [code, at])).toEqual([
          ["E_RAW_TIME_WINDOW", place(source)],
        ]);
        expect(report.findings[0]?.message).toContain("object literal without them");
      }
      // A spread beside a named start or end hides nothing: the call sends a window.
      const named = await checkAddonScopes({
        directory: await addon(
          [entryList],
          direct("{ ...{ userId: ctx.userId }, start: week.start, end: week.end }"),
        ),
      });
      expect(named.findings.map(({ code }) => code)).toEqual(["E_RAW_TIME_WINDOW"]);
      expect(named.findings[0]?.message).not.toContain("object literal without them");
    },
    timeoutMs,
  );

  it(
    "accepts a call under a raw-time-window comment that gives a reason, and lists it",
    async () => {
      const reason = "the import replays a recorded request as it was sent";
      const source = direct(window, `  // raw-time-window: ${reason}\n`);
      const directory = await addon([entryList], source);
      const report = await checkAddonScopes({ directory });
      expect(report.findings).toEqual([]);
      expect(report.escapes).toEqual([
        expect.objectContaining({
          code: "E_RAW_TIME_WINDOW",
          item: view,
          operation: entryList,
          at: place(source),
          reason,
        }),
      ]);
      const result = verify(directory);
      expect(result.status, result.stdout + result.stderr).toBe(0);
      expect(result.stdout).toContain(
        `accepted E_RAW_TIME_WINDOW ${view} calls ${entryList} directly at ${place(source)}. Reason given: ${reason}`,
      );
      // The readiness report passes the scope check and shows the accepted call to the person who reads it.
      const ready = await checkAddonReadiness({ directory, audit: false });
      expect(ready.checks.find(({ id }) => id === "scopes")).toMatchObject({
        status: "pass",
        message: expect.stringContaining(
          `Accepted E_RAW_TIME_WINDOW: ${view} calls ${entryList} directly at ${place(source)}. Reason given: ${reason}`,
        ),
      });
      // The comment also counts above the statement when the call starts on a later line.
      const wrapped = direct(
        window,
        `  // raw-time-window: ${reason}\n`,
        "\n    await ctx.clockify",
      );
      const second = await checkAddonScopes({ directory: await addon([entryList], wrapped) });
      expect(second.findings).toEqual([]);
      expect(second.escapes.map(({ at }) => at)).toEqual([place(wrapped)]);
    },
    timeoutMs,
  );

  it(
    "shows each accepted finding and its reason in the verify step of the request workflow",
    async () => {
      const directory = await mkdtemp(join(tmpdir(), "creator-helpers-workflow-"));
      onTestFinished(() => rm(directory, { recursive: true, force: true }));
      await startAddonRequest({ directory, request: "Show the hours I logged in one week." });
      await writeFile(
        join(directory, "addon.spec.json"),
        JSON.stringify({
          specVersion: 2,
          key: "week-hours",
          name: "Week hours",
          description: "Shows the hours a user logged in one week.",
          runtime: "node",
          store: "sqlite",
          components: { hours: { type: "sidebar", views: { week: { uses: [entryList] } } } },
          outside: {
            search: {
              address: { url: "https://search.example.com" },
              sends: ["the words to find"],
            },
          },
          jobs: { index: {} },
          // The questions that a list of time entries raises, each with an answer, as an approval needs.
          decisions: Object.fromEntries(
            Object.entries({
              "period.timeZone": "fixed",
              "people.viewers": "own",
              "period.weekStart": "monday",
              "period.runningTimers": "counted",
              "period.entryTypes": "all",
            }).map(([id, choice]) => [id, { choice, by: "answered" }]),
          ),
        }),
      );
      await writeFile(join(directory, "workflow/invariants.ts"), oneInvariant);
      await proposeAddon({ directory });
      await approveAddon({ directory, by: "creator-helpers test", unattended: true });
      await generateApprovedAddon({ directory });
      await symlink(resolve(kit, "../node_modules"), join(directory, "node_modules"), "junction");
      const reason = "the import replays a recorded request as it was sent";
      const rate = "a rate per second";
      const product = `  // hours-fraction: ${rate}\n  hours += (hours / 7) * 3600;\n`;
      const source = await format(direct(window, `${product}  // raw-time-window: ${reason}\n`), {
        parser: "typescript",
      });
      await writeFile(join(directory, `src/handlers/${view}.ts`), source);
      const search = "the service takes a search by POST";
      await writeFile(
        join(directory, "src/handlers/jobs.index.ts"),
        `import type { JobHandler } from "../generated/handlers.js";

const handler: JobHandler<"jobs.index"> = async (ctx) => {
  // raw-send: ${search}
  const found = await ctx.outside.search.fetch("/find", { method: "POST" });
  return { status: found.status };
};
export default handler;
`,
      );

      const result = await verifyAddon({ directory, offline: false });
      const step = result.checks.find(({ id }) => id === "verify");
      expect(step?.ok, step?.message).toBe(true);
      expect(step?.message).toContain(
        `accepted E_RAW_TIME_WINDOW ${view} calls ${entryList} directly at ${place(source)}. Reason given: ${reason}`,
      );
      expect(step?.message).toMatch(
        /accepted E_RAW_SEND jobs\.index .* at src\/handlers\/jobs\.index\.ts:5, .* Reason given: the service takes/,
      );
      expect(step?.message).toMatch(
        new RegExp(`^accepted E_HOURS_FRACTION ${view} .* Reason given: ${rate}$`, "m"),
      );
    },
    timeoutMs,
  );

  it(
    "rejects a raw-time-window comment without a reason, or one that is not directly above",
    async () => {
      const empty = await checkAddonScopes({
        directory: await addon([entryList], direct(window, "  // raw-time-window:  \n")),
      });
      expect(empty.findings.map(({ code }) => code)).toEqual(["E_RAW_TIME_WINDOW"]);
      expect(empty.findings[0]?.message).toContain("gives no reason");
      expect(empty.escapes).toEqual([]);
      const apart = await checkAddonScopes({
        directory: await addon(
          [entryList],
          direct(window, "  // raw-time-window: stale comment\n  hours += 0;\n"),
        ),
      });
      expect(apart.findings.map(({ code }) => code)).toEqual(["E_RAW_TIME_WINDOW"]);
    },
    timeoutMs,
  );

  it(
    "refuses to check when the SDK exports no helper-operations.json, instead of skipping the check",
    async () => {
      const directory = await addon([entryList], direct(window));
      hidden.module = sdkManifest;
      onTestFinished(() => {
        hidden.module = "";
      });
      for (const optional of [false, true])
        await expect(checkAddonScopes({ directory, optional })).rejects.toMatchObject({
          code: "E_SPEC_PEER",
          item: sdkManifest,
          reason: expect.stringContaining("Install a build that exports helper-operations.json."),
        });
    },
    timeoutMs,
  );
});

/** The smallest invariants file that a proposal accepts. */
const oneInvariant = `import { defineInvariants } from "@apet97/clockify-addon-sdk/testing";
export const invariants = defineInvariants({
  invariants: [{ name: "the view answers", description: "The view never fails.", check: () => undefined }],
  steps: [{ name: "a user opens the page", run: () => undefined }],
});
`;

describe("a handler that is still the generated stub", () => {
  it(
    "is pending in verify:fast, fails verify and the readiness check by name, and passes both once written",
    async () => {
      const directory = await addon([entryList]);
      const unwritten = `E_OPERATION_UNUSED ${view} lists ${entryList} in uses, but its handler is still the generated stub.`;
      // The Stop hook runs verify:fast after each step of the work, so an unwritten handler must not block it.
      const fast = script(directory, "verify:fast");
      expect(fast.status, fast.output).toBe(0);
      expect(fast.output).toContain(`pending ${unwritten}`);
      const full = script(directory, "verify");
      expect(full.status).not.toBe(0);
      expect(full.output).toContain(unwritten);
      expect(full.output).not.toContain(`pending ${unwritten}`);
      const ready = await checkAddonReadiness({ directory, audit: false });
      expect(ready.ready).toBe(false);
      expect(ready.checks.find(({ id }) => id === "scopes")).toMatchObject({
        status: "fail",
        message: expect.stringContaining(unwritten),
      });

      await writeFile(
        join(directory, `src/handlers/${view}.ts`),
        await format(withKitHelper(', { userId: ctx.userId, types: ["REGULAR"] }'), {
          parser: "typescript",
        }),
      );
      for (const name of ["verify:fast", "verify"]) {
        const written = script(directory, name);
        expect(written.status, written.output).toBe(0);
        expect(written.output).not.toContain("pending");
      }
    },
    timeoutMs,
  );

  it(
    "is still the stub after a change of its format",
    async () => {
      const directory = await addon([entryList]);
      const file = join(directory, `src/handlers/${view}.ts`);
      const stub = await readFile(file, "utf8");
      const styled = await format(stub, { filepath: file, singleQuote: true, useTabs: true });
      expect(styled).not.toBe(stub);
      await writeFile(file, styled);
      const { findings } = await checkAddonScopes({ directory });
      expect(findings.find(({ item }) => item === view)).toMatchObject({
        code: "E_OPERATION_UNUSED",
        stub: true,
      });
    },
    timeoutMs,
  );
});

describe("a read of the process's own clock in the code a handler reaches", () => {
  /** A view that answers `at`, which `body` declares. */
  const clocked = (
    body: string,
    imports = "",
  ) => `import { json } from "@apet97/clockify-addon-sdk/define";
${imports}import type { ViewHandler } from "../generated/handlers.js";

const handler: ViewHandler<"${view}"> = async (ctx) => {
${body}
  return json({ at });
};
export default handler;
`;
  const lineOf = (source: string, text: string) =>
    source.split("\n").findIndex((line) => line.includes(text)) + 1;
  const at = (source: string, text: string) => `src/handlers/${view}.ts:${lineOf(source, text)}`;

  it(
    "rejects Date.now(), new Date() without an argument and performance.timeOrigin, in a handler and in its library code",
    async () => {
      const source = clocked(
        `  const started = Date.now();
  const today = new Date().toISOString().slice(0, 10);
  const wall = performance.timeOrigin + performance.now();
  const at = [started, today, wall, stamp()];`,
        'import { stamp } from "../lib/stamp.js";\n',
      );
      const directory = await addon([], source);
      await mkdir(join(directory, "src/lib"), { recursive: true });
      await writeFile(
        join(directory, "src/lib/stamp.ts"),
        'const read = Date.now;\nexport const stamp = () => read() - Date["now"]();\n',
      );
      const report = await checkAddonScopes({ directory });
      expect(report.ok).toBe(false);
      expect(report.findings.map(({ code, item, at }) => [code, item, at])).toEqual([
        ["E_RAW_CLOCK", view, at(source, "Date.now()")],
        ["E_RAW_CLOCK", view, at(source, "new Date()")],
        ["E_RAW_CLOCK", view, at(source, "performance.timeOrigin")],
        ["E_RAW_CLOCK", view, "src/lib/stamp.ts:2"],
        ["E_RAW_CLOCK", view, "src/lib/stamp.ts:1"],
      ]);
      const { message } = report.findings[0]!;
      expect(message).toContain("Date.now()");
      expect(message).toContain(at(source, "Date.now()"));
      expect(message).toContain("ctx.now()");
      const result = verify(directory);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(`E_RAW_CLOCK ${message}`);
    },
    timeoutMs,
  );

  it(
    "accepts the handler's clock, a date made from a given time and a duration from performance.now()",
    async () => {
      const directory = await addon(
        [],
        clocked(`  const began = performance.now();
  const today = new Date(ctx.now()).toISOString().slice(0, 10);
  const at = [ctx.now(), today, Date.parse("2026-03-08T07:00:00Z"), performance.now() - began];`),
      );
      const result = verify(directory);
      expect(result.status, result.stdout + result.stderr).toBe(0);
      expect(await findings(directory)).toEqual([]);
    },
    timeoutMs,
  );

  it(
    "accepts a read under a raw-clock comment that gives a reason, lists it, and rejects a comment without one",
    async () => {
      const reason = "the request timeout runs on the real clock";
      const source = clocked(`  // raw-clock: ${reason}
  const at = Date.now();`);
      const directory = await addon([], source);
      const report = await checkAddonScopes({ directory });
      expect(report.findings).toEqual([]);
      expect(report.escapes).toEqual([
        expect.objectContaining({
          code: "E_RAW_CLOCK",
          item: view,
          at: at(source, "Date.now()"),
          reason,
        }),
      ]);
      const result = verify(directory);
      expect(result.status, result.stdout + result.stderr).toBe(0);
      expect(result.stdout).toContain(
        `accepted E_RAW_CLOCK ${view} reads the process's clock with Date.now() at ${at(source, "Date.now()")}. Reason given: ${reason}`,
      );

      for (const nothing of ["", " <reason>"]) {
        const empty = await checkAddonScopes({
          directory: await addon(
            [],
            clocked(`  // raw-clock:${nothing}\n  const at = Date.now();`),
          ),
        });
        expect(empty.findings.map(({ code }) => code)).toEqual(["E_RAW_CLOCK"]);
        expect(empty.findings[0]?.message).toContain("gives no reason");
        expect(empty.escapes).toEqual([]);
      }
    },
    timeoutMs,
  );
});

describe("the amount of a detailed report row", () => {
  const reads = (body: string) => `import { json } from "@apet97/clockify-addon-sdk/define";
import {
  detailedAmount,
  detailedEntries,
  detailedFilter,
} from "@apet97/clockify115-sdk/reports";
import type { ViewHandler } from "../generated/handlers.js";

const handler: ViewHandler<"${view}"> = async (ctx) => {
  const report = await ctx.clockify.reports.detailed({
    dateRangeStart: "2026-11-02T00:00:00.000Z",
    dateRangeEnd: "2026-11-08T23:59:59.999Z",
    detailedFilter: detailedFilter({ page: 1 }),
  });
  let total = 0;
  for (const row of detailedEntries(report)) {
${body}
  }
  return json({ total, exact: detailedAmount({}, "EARNED") });
};
export default handler;
`;
  const report = async (body: string) =>
    checkAddonScopes({ directory: await addon(["reports.detailed"], reads(body)) });

  it(
    "rejects a read of the rounded amount, in each form, and names detailedAmount",
    async () => {
      for (const body of [
        "    total += Number(row.amount);",
        '    total += Number(row["amount"]);',
        "    const { amount } = row;\n    total += Number(amount);",
        "    total += (row as unknown as { amount: number }).amount;",
        "    total += (row as any).amount;",
      ])
        expect(
          (await report(body)).findings.map(({ code }) => code),
          body,
        ).toEqual(["E_ROUNDED_AMOUNT"]);
      const result = verify(
        await addon(["reports.detailed"], reads("    total += Number(row.amount);")),
      );
      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(
        /E_ROUNDED_AMOUNT .*reads amount of a detailed report row at src\/handlers\/.*detailedAmount\(row, "EARNED", "EARNED"\)/,
      );
    },
    timeoutMs,
  );

  it(
    "accepts detailedAmount, an amount of another record and a read with a reason",
    async () => {
      const right = await report(`    const earned = detailedAmount(row, "EARNED", "EARNED");
    const line = { amount: earned?.value ?? 0 };
    total += line.amount;`);
      expect(right.findings).toEqual([]);
      const reason = "the page shows one row as Clockify shows it";
      const accepted = await report(
        `    // rounded-amount: ${reason}\n    total = Number(row.amount);`,
      );
      expect(accepted.findings).toEqual([]);
      expect(accepted.escapes).toMatchObject([{ code: "E_ROUNDED_AMOUNT", reason }]);
    },
    timeoutMs,
  );
});

describe("time added to the start of a local day", () => {
  const sums = (
    body: string,
  ) => `import { clockHourIn, dayWindow, json } from "@apet97/clockify-addon-sdk/define";
import { localPeriod, startOfDayIn } from "@apet97/clockify115-sdk/dates";
import type { ViewHandler } from "../generated/handlers.js";

const HOUR = 3_600_000;
const MOMENT = 1;
const day = "2026-11-01";
const zone = "America/New_York";
const midnight = () => Date.parse(startOfDayIn(day, zone));
const span = () => ({ start: midnight(), end: 0 });

const handler: ViewHandler<"${view}"> = async (ctx) => {
${body}
  return json({ at, all: [ctx.now(), span().end, clockHourIn, dayWindow, localPeriod, HOUR, MOMENT] });
};
export default handler;
`;
  const report = async (body: string) =>
    checkAddonScopes({ directory: await addon([], sums(body)) });

  it(
    "rejects each way to add it, and names clockHourIn",
    async () => {
      const missed: string[] = [];
      for (const body of [
        "  const at = Date.parse(startOfDayIn(day, zone)) + 9 * HOUR;",
        "  const at = 9 * HOUR + midnight();",
        "  const { start } = ctx.days(day);\n  const at = new Date(start).getTime() + 9 * HOUR;",
        "  const at = Date.parse(dayWindow(day, day, zone).start) + 9 * HOUR;",
        "  const week = localPeriod(day, { timeZone: zone });\n  const at = Date.parse(week.end) + 9 * HOUR;",
        "  const at = span().start + 9 * HOUR;",
        "  let at = midnight();\n  at += 9 * HOUR;",
        "  const at = new Date(startOfDayIn(day, zone));\n  at.setUTCHours(13);",
        "  const at = new Date(startOfDayIn(day, zone));\n  at.setUTCDate(at.getUTCDate() + 1);",
        "  const at = new Date(midnight()).setDate(2);",
        "  const at = Date.parse(dayWindow(day, day, zone).end) - 9 * HOUR;",
        "  const at = midnight() - HOUR;",
        "  const at = midnight() - 1_000;",
        "  const days = zone.length;\n  const at = midnight() - days * 24 * HOUR;",
        "  let at = midnight();\n  at -= 7 * 24 * HOUR;",
        '  const at = Date.parse(dayWindow(day, day, zone)["start"]) + 9 * HOUR;',
        "  let from = 0;\n  from = midnight();\n  const at = from + 9 * HOUR;",
        "  const at = (zone ? midnight() : 0) + 9 * HOUR;",
        "  const at = +new Date(startOfDayIn(day, zone)) + 9 * HOUR;",
        "  const at = Number(new Date(startOfDayIn(day, zone))) + 9 * HOUR;",
      ]) {
        const codes = (await report(body)).findings.map(({ code }) => code);
        if (codes.join() !== "E_RAW_DAY_HOUR") missed.push(body);
      }
      expect(missed).toEqual([]);
      const result = verify(
        await addon([], sums("  const at = Date.parse(startOfDayIn(day, zone)) + 9 * HOUR;")),
      );
      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(
        /E_RAW_DAY_HOUR .*start of a local day with \+ at src\/handlers\/.*clockHourIn\(day, hour, timeZone\)/,
      );
    },
    timeoutMs,
  );

  it(
    "accepts the helper, a difference, the last moment of a day, another sum, text and a sum with a reason",
    async () => {
      const { findings, escapes } = await report(`  let started = 0;
  started = ctx.now();
  const at = [
    midnight() - started,
    clockHourIn(day, 9, zone),
    ctx.now() - midnight(),
    midnight() - ctx.now(),
    Date.parse(dayWindow(day, day, zone).end) - midnight(),
    midnight() - Date.parse(day),
    Date.parse(dayWindow(day, day, zone).end) - 1,
    midnight() - MOMENT,
    ctx.now() + 9 * HOUR,
    startOfDayIn(day, zone) + " is the start",
    // raw-day-hour: the chart shows elapsed hours
    midnight() + 9 * HOUR,
  ];`);
      expect(findings).toEqual([]);
      expect(escapes).toMatchObject([
        { code: "E_RAW_DAY_HOUR", reason: "the chart shows elapsed hours" },
      ]);
    },
    timeoutMs,
  );
});

describe("a number setting in the spec", () => {
  const limits = {
    specVersion: 2,
    key: "limits",
    name: "Limits",
    description: "Keeps a limit.",
    runtime: "node",
    store: "sqlite",
  };
  const spec = (setting: object, grouped = false) => {
    const settings = [{ id: "limit", name: "Limit", type: "NUMBER", ...setting }];
    return {
      settings: {
        kind: "managed",
        tabs: [
          {
            id: "general",
            name: "General",
            ...(grouped ? { groups: [{ id: "more", title: "More", settings }] } : { settings }),
          },
        ],
      },
    };
  };

  it(
    "takes whole numbers unless the spec allows fractions, and refuses a default that does not fit",
    async () => {
      await expect(project(spec({ value: 7.5 }))).rejects.toThrow(
        /takes whole numbers only\. Set fractions to true/,
      );
      await expect(project(spec({ type: "TXT", fractions: true }))).rejects.toThrow(/fractions/);
      const directory = await project(spec({ value: 7.5, fractions: true }));
      expect(await readFile(join(directory, "manifest.json"), "utf8")).not.toContain("fractions");
    },
    timeoutMs,
  );

  it(
    "shows the approver which numbers the add-on takes",
    async () => {
      const line = async (setting: object, grouped?: boolean) => {
        const directory = await mkdtemp(join(tmpdir(), "creator-helpers-"));
        onTestFinished(() => rm(directory, { recursive: true, force: true }));
        await startAddonRequest({ directory, request: "Keep a limit." });
        await writeFile(
          join(directory, "addon.spec.json"),
          JSON.stringify({ ...limits, ...spec(setting, grouped) }),
        );
        await writeFile(join(directory, "workflow/invariants.ts"), oneInvariant);
        const { proposal } = await proposeAddon({ directory });
        return /- `limit`.*/.exec(await readFile(proposal, "utf8"))?.[0];
      };
      expect(await line({ value: 7 })).toBe(
        '- `limit` "Limit" (NUMBER, whole numbers only, default 7, ADMINS can change it)',
      );
      expect(await line({ value: 7, fractions: true })).toBe(
        '- `limit` "Limit" (NUMBER, fractions allowed, default 7, ADMINS can change it)',
      );
      // A setting in a group is a setting that the approver accepts too.
      expect(await line({ value: 7 }, true)).toBe(
        '- `limit` "Limit" (NUMBER, whole numbers only, default 7, ADMINS can change it)',
      );
    },
    timeoutMs,
  );
});

describe("the generated handler stub", () => {
  const stubOf = async (uses: readonly string[]) =>
    readFile(join(await addon(uses), `src/handlers/${view}.ts`), "utf8");
  const manifestOf = (name: string) =>
    JSON.parse(
      readFileSync(
        createRequire(import.meta.url).resolve(`${name}/helper-operations.json`),
        "utf8",
      ),
    ) as {
      helpers: Record<string, { uses: string[]; mayUse?: string[] }>;
      wallClockWindows?: Record<string, { helpers: string[] }>;
    };

  it(
    "starts a time-entry read from timeEntriesIn and dayWindow, says why, and its example passes verify",
    async () => {
      const stub = await stubOf([entryList]);
      expect(stub).toContain("timeEntriesIn(ctx.clockify, dayWindow(");
      expect(stub).toContain('"@apet97/clockify-addon-sdk/define"');
      const why = stub.split("\n").filter((line) => line.includes("wall-clock time"));
      expect(why).toHaveLength(1);
      expect(why[0]).toContain("caller's time zone");
      // The direct call with its parameter list is not offered as the way to read entries.
      expect(stub).not.toContain("listForUser(");
      expect(stub).not.toContain("start?");
      expect(stub).not.toContain("end?");
      for (const name of manifestOf("@apet97/clockify115-sdk").wallClockWindows![entryList]!
        .helpers)
        expect(stub).toContain(name);

      // The example is a working call: put into a handler as it stands, it passes the project's checks.
      const example = stub
        .split("\n")
        .find((line) => line.includes("timeEntriesIn(ctx.clockify"))!
        .replace(/^\/\/\s*/, "")
        .replace("…", "hours += entryHours(entry);");
      const directory = await addon(
        [entryList],
        handler(define("timeEntriesIn"), `  const userId = ctx.userId;\n  ${example}`),
      );
      const result = verify(directory);
      expect(result.status, result.stdout + result.stderr).toBe(0);
    },
    timeoutMs,
  );

  it("shows each kit helper with a call, and keeps the direct call where it sends no time window", async () => {
    const { helpers } = manifestOf("@apet97/clockify-addon-sdk");
    const stub = await stubOf([...new Set(Object.values(helpers).flatMap(({ uses }) => uses))]);
    for (const name of Object.keys(helpers)) expect(stub).toContain(`${name}(ctx.clockify`);
    expect(stub).toContain("ctx.clockify.users.list({");
    expect(stub).toContain("ctx.clockify.workspaces.get()");
  });

  it(
    "shows only calls that compile with the kit and need only the operations that it names",
    () => {
      const { helpers } = manifestOf("@apet97/clockify-addon-sdk");
      const examples = Object.entries(helperExamples).map(([name, [call]]) => {
        const { uses, mayUse = [] } = helpers[name]!;
        // The one helper that reads the context of a webhook.
        const slot =
          name === "deliveredEntry" ? 'webhook({ events: "NEW_TIME_ENTRY", ' : "action({ ";
        const operations = JSON.stringify([...uses, ...mayUse]);
        return `void ${slot}uses: ${operations}, async handler(ctx) { ${call!.replace("…", "void entry;")} } });`;
      });
      const source = [
        `import { action, dayWindow, webhook, ${Object.keys(helperExamples).join(", ")} } from "../src/define";`,
        "declare const userId: string, projectId: string;",
        "declare const entry: { id: string; userId: string; timeInterval: { start: string } };",
        ...examples,
      ];
      const file = resolve(import.meta.dirname, "helper-examples.ts");
      const options: ts.CompilerOptions = {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        lib: ["lib.es2024.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"],
        types: ["node"],
        strict: true,
        skipLibCheck: true,
        noEmit: true,
      };
      const host = compilerHost(ts, kit, options);
      const { getSourceFile } = host;
      host.getSourceFile = (name, ...rest) =>
        name === file
          ? ts.createSourceFile(name, source.join("\n"), ts.ScriptTarget.ES2022, true)
          : getSourceFile(name, ...rest);
      const program = ts.createProgram({ rootNames: [file], options, host });
      const errors = ts.getPreEmitDiagnostics(program).map((error) => {
        const at = error.file?.getLineAndCharacterOfPosition(error.start ?? 0).line ?? 0;
        return [
          error.file?.fileName === file ? source[at] : error.file?.fileName,
          ts.flattenDiagnosticMessageText(error.messageText, " "),
        ];
      });
      expect(errors).toEqual([]);
    },
    timeoutMs,
  );
});

describe("the recipes", () => {
  it.each([
    ["local-time.md", ["viewerCalendar(", "workedDays(", "workShifts(", "stopTimer("]],
    [
      "outside-service.md",
      ["ctx.deliver(", ".fetch(address, {", "hook.problem(", "ctx.secrets.put("],
    ],
  ])(
    "%s recommends a spec and handlers that pass verify",
    async (name, calls) => {
      const recipe = await readFile(
        resolve(kit, "../create-clockify-addon/skill/references", name),
        "utf8",
      );
      const blocks = (language: string) =>
        [...recipe.matchAll(new RegExp("```" + language + "\\n([\\s\\S]*?)```", "g"))].map(
          ([, text]) => text!,
        );
      const sources = blocks("ts");
      for (const call of calls) expect(sources.join("\n")).toContain(call);
      const directory = await project(
        JSON.parse(blocks("json")[0]!) as object,
        // A block without a handler type is a part of a test.
        Object.fromEntries(
          sources.flatMap((source) => {
            const slot = /\w+Handler<"([^"]+)">/.exec(source)?.[1];
            return slot ? [[slot, source]] : [];
          }),
        ),
      );
      const result = verify(directory);
      expect(result.status, result.stdout + result.stderr).toBe(0);
      expect(await findings(directory)).toEqual([]);
    },
    timeoutMs,
  );
});

describe("the test harness of a project that has only webhooks", () => {
  const entries = "webhooks.entries";
  const mark = `import { timeEntryUpdate } from "@apet97/clockify115-sdk/updates";
import type { WebhookHandler } from "../generated/handlers.js";
const handler: WebhookHandler<"${entries}"> = async (ctx) => {
  const timeEntryId = ctx.payload.id;
  const entry = await ctx.clockify.timeEntries.get({ timeEntryId });
  if (entry.description === "seen") return;
  const body = timeEntryUpdate.body(entry, { description: "seen" });
  await ctx.clockify.timeEntries.update({ timeEntryId, body });
};
export default handler;
`;
  // The test acts as a person and reads the result on the next line. It does not touch the emulator's clock.
  const test = `import assert from "node:assert/strict";
import { test } from "node:test";
import { startTwin } from "./twin.js";
test("the add-on marks a new entry", async (t) => {
  const twin = await startTwin(t);
  const entry = { start: "2026-11-02T09:00:00Z", end: "2026-11-02T10:00:00Z", description: "todo" };
  const created = await twin.user("POST", "/time-entries", entry);
  const read = await twin.user("GET", "/time-entries/" + created.body.id);
  assert.equal(read.body.description, "seen");
});
`;

  it(
    "starts the add-on, and its user helper returns after the add-on handled the webhooks of the change",
    async () => {
      const directory = await project(
        {
          webhooks: {
            entries: {
              events: ["NEW_TIME_ENTRY", "TIMER_STOPPED", "TIME_ENTRY_UPDATED"],
              uses: ["timeEntries.get", "timeEntries.update"],
            },
          },
        },
        { [entries]: mark },
      );
      expect(existsSync(join(directory, "tests/routes.test.ts"))).toBe(false);
      await writeFile(join(directory, "tests/webhook.test.ts"), test);
      const run = spawnSync(
        process.execPath,
        ["--import", "tsx", "--test", "tests/webhook.test.ts"],
        { cwd: directory, encoding: "utf8" },
      );
      expect(run.status, run.stdout + run.stderr).toBe(0);
      const checked = verify(directory);
      expect(checked.status, checked.stdout + checked.stderr).toBe(0);
    },
    timeoutMs,
  );
});
