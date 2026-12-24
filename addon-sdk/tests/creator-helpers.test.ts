import { readFileSync } from "node:fs";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { format } from "prettier";
import {
  approveAddon,
  checkAddonReadiness,
  checkAddonScopes,
  generateApprovedAddon,
  proposeAddon,
  startAddonRequest,
  verifyAddon,
} from "create-clockify-addon";
import { helperOperations } from "../../create-clockify-addon/src/scopes.mjs";
import {
  addon,
  define,
  entryList,
  findings,
  handler,
  oneInvariant,
  timeoutMs,
  verify,
  view,
  withKitHelper,
} from "./creator-projects";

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

describe("the kit's helper-operations.json", () => {
  it(
    "lists each helper of define that calls Clockify, with what it always calls and what it may call",
    () => {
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
      expect(JSON.parse(readFileSync(join(kit, "helper-operations.json"), "utf8"))).toEqual(
        expected,
      );
    },
    timeoutMs,
  );
});

describe("a direct call of an operation whose time window Clockify reads on the caller's clock", () => {
  /** Each request asks for one row, because another check reports a list that is read to its first page. */
  const direct = (request: string, above = "", call = "await ctx.clockify") =>
    handler(
      define(),
      `${above}  const entries = ${call}.timeEntries.listForUser(${request});
  for (const entry of entries) hours += entryHours(entry);`,
    );
  const window = '{ userId: ctx.userId, start: week.start, end: week.end, "page-size": 1 }';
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
      const directory = await addon([entryList], direct('{ userId: ctx.userId, "page-size": 1 }'));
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
        direct('{ userId: ctx.userId, "page-size": 1 }, { timeoutInSeconds: 5 }'),
        // A spread adds the keys of its type, and this type has neither start nor end.
        direct("{ ...page, userId: ctx.userId }", '  const page = { page: 1, "page-size": 1 };\n'),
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
        direct('{ userId: ctx.userId, "page-size": 1, ...week }'),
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
        direct('{ userId: ctx.userId, "page-size": 1, ...(week as object) }'),
        direct("request", '  const request = { userId: ctx.userId, "page-size": 1 };\n'),
        direct('{ userId: ctx.userId, "page-size": 1, ["start"]: week.start }'),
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
          direct('{ ...{ userId: ctx.userId }, start: week.start, end: week.end, "page-size": 1 }'),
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
      const ready = await checkAddonReadiness({ directory, audit: false, planted: false });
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
          views: { week: { uses: [entryList] } },
          outside: {
            search: {
              address: { url: "https://search.example.com" },
              sends: ["the words to find"],
            },
          },
          jobs: { index: {} },
          // The questions that a list of time entries and a send from a job raise, each with an answer, as an approval needs.
          decisions: Object.fromEntries(
            Object.entries({
              "period.timeZone": "fixed",
              "people.viewers": "own",
              "period.weekStart": "monday",
              "period.runningTimers": "counted",
              "period.entryTypes": "all",
              "delivery.lostAnswer": "leave",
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
    "reads each comment above one call, in any order, and a reason of two lines",
    async () => {
      const firstPage = window.replace('"page-size": 1', '"page-size": 50');
      const raw = "raw-time-window: the import replays a recorded request";
      const page = "first-page: one page holds the day";
      for (const lines of [
        [raw, page],
        [page, raw],
        [`${page},`, "because nobody logs more", raw, "as it was sent"],
        ["The week of the viewer.", raw, page],
      ]) {
        const above = lines.map((line) => `  // ${line}\n`).join("");
        const directory = await addon([entryList], direct(firstPage, above));
        const { findings, escapes } = await checkAddonScopes({ directory });
        expect(findings, above).toEqual([]);
        const reasons = Object.fromEntries(escapes.map(({ code, reason }) => [code, reason]));
        const long = lines.length === 4 && lines[3] === "as it was sent";
        expect(reasons, above).toEqual({
          E_RAW_TIME_WINDOW: `the import replays a recorded request${long ? " as it was sent" : ""}`,
          E_FIRST_PAGE: `one page holds the day${long ? ", because nobody logs more" : ""}`,
        });
      }
      // The comment of another line, and one without a reason, accept nothing.
      for (const above of [
        `  // ${raw}\n\n  // ${page}\n`,
        `  // ${page}\n  // raw-time-window:\n`,
        `  // raw-time-window:\n  // ${page}\n`,
      ]) {
        const directory = await addon([entryList], direct(firstPage, above));
        const { findings } = await checkAddonScopes({ directory });
        expect(
          findings.map(({ code }) => code),
          above,
        ).toEqual(["E_RAW_TIME_WINDOW"]);
      }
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
      expect(empty.findings[0]?.message).toMatch(
        / instead\..* The raw-time-window comment above the call gives no reason\. Write one after the colon\.$/,
      );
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
