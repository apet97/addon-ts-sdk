import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import ts from "typescript";
import {
  checkAddonScopes,
  generateFromSpec,
  proposeAddon,
  startAddonRequest,
} from "create-clockify-addon";
import { helperExamples, seenExample } from "../../create-clockify-addon/src/compile.mjs";
import { compilerHost } from "../../create-clockify-addon/src/compiler-host.mjs";
import {
  addon,
  define,
  entryList,
  findings,
  handler,
  oneInvariant,
  project,
  timeoutMs,
  verify,
  view,
} from "./creator-projects";

const kit = resolve(import.meta.dirname, "..");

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
    detailedFilter: detailedFilter({ page: 1, pageSize: 1 }),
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

describe("the ID of a report row", () => {
  const reads = (body: string) => `import { json } from "@apet97/clockify-addon-sdk/define";
import {
  detailedEntries,
  detailedFilter,
  detailedRowId,
  summaryFilter,
  summaryGroups,
} from "@apet97/clockify115-sdk/reports";
import type { ViewHandler } from "../generated/handlers.js";

const handler: ViewHandler<"${view}"> = async (ctx) => {
  const range = {
    dateRangeStart: "2026-11-02T00:00:00.000Z",
    dateRangeEnd: "2026-11-08T23:59:59.999Z",
  };
  const groups = summaryGroups(
    await ctx.clockify.reports.summary({ ...range, summaryFilter: summaryFilter(["CLIENT"]) }),
  );
  const rows = detailedEntries(
    await ctx.clockify.reports.detailed({
      ...range,
      detailedFilter: detailedFilter({ page: 1, pageSize: 1 }),
    }),
  );
  const ids: unknown[] = [rows.map(detailedRowId), groups.length];
${body}
  return json({ ids });
};
export default handler;
`;
  const found = async (body: string) =>
    (
      await checkAddonScopes({
        directory: await addon(["reports.summary", "reports.detailed"], reads(body)),
      })
    ).findings;

  it(
    "rejects id, which Clockify never sends, and accepts _id",
    async () => {
      // The first line is from an add-on that so made no invoice for any client and reported success.
      for (const [body, says] of [
        [
          "  ids.push(groups.flatMap(({ id, duration }) => (id && duration ? [id] : [])));",
          /reads id of a group of a summary report .*String\(group\._id \?\? ""\)/,
        ],
        ["  for (const group of groups) ids.push(group.id);", /a group of a summary report/],
        [
          "  for (const group of groups) for (const task of group.children ?? []) ids.push(task.id);",
          /a group of a summary report/,
        ],
        [
          "  for (const row of rows) ids.push(row.id);",
          /a detailed report row .*detailedRowId\(row\)/,
        ],
        // A comparison of which one side was corrected finds nothing and says nothing.
        ...[
          "ids.push(groups.find((old) => groups.some((group) => old._id === group.id)));",
          "ids.push(groups.map((group) => ({ _id: group.id, name: group.name })));",
          'ids.push(groups.map((group) => (group._id ? group.id : "")));',
          "ids.push(groups.map((group) => [group.id, group._id]));",
          "ids.push(groups.map((old) => groups.map((group) => old._id ?? group.id)));",
        ].map((line) => [`  ${line}`, /a group of a summary report/] as const),
      ] as const) {
        const findings = await found(body);
        expect(
          findings.map(({ code }) => code),
          body,
        ).toEqual(["E_REPORT_ROW_ID"]);
        expect(findings[0]?.message).toMatch(says);
      }
      expect(
        await found(`  for (const group of groups) ids.push(group._id ?? group.id, group.name);
  ids.push(groups.map(({ _id, id }) => _id ?? id));
  ids.push(rows.map((row) => {
    const { id = row["_id"] } = row;
    return id;
  }));
  ids.push(groups.map((group) => String((group._id as unknown) ?? group.id ?? "")));
  ids.push(groups.map((group) => (group._id ? group._id : group.id)));
  const clients = groups.map(({ _id, name }) => ({ id: _id, name }));
  ids.push(clients.map(({ id }) => id));`),
      ).toEqual([]);
    },
    timeoutMs,
  );
});

describe("the status of a person", () => {
  /** A view that finds one person of the workspace and uses `body`. */
  const looks = (
    list: string,
    body: string,
  ) => `import { json, listAll } from "@apet97/clockify-addon-sdk/define";
import type { ViewHandler } from "../generated/handlers.js";

interface Member { readonly id: string; readonly status?: string }
interface Task { readonly id: string; readonly status?: string }
const handler: ViewHandler<"${view}"> = async (ctx) => {
  const people = await listAll(ctx.clockify.users.list, { ${list}, "include-roles": false });
  const user = people.find(({ id }) => id === ctx.userId)!;
  const member: Member = user;
  const task: Task = { id: "t", status: "ACTIVE" };
  return json({ found: ${body}, member: member.id, task: task.id });
};
export default handler;
`;
  const found = async (list: string, body: string) =>
    (
      await checkAddonScopes({ directory: await addon(["users.list"], looks(list, body)) })
    ).findings.map(({ code, message }) => [code, message] as const);

  it(
    "is no answer to the question whether somebody is deactivated, unlike the filter of the list",
    async () => {
      for (const body of [
        'user.status === "ACTIVE"',
        'user.status !== "INACTIVE"',
        'member.status && !["ACTIVE", "PENDING"].includes(member.status)',
        'member.status === "INACTIVE"',
      ]) {
        const [first = [], ...others] = await found('status: "ALL"', body);
        expect(first[0], body).toBe("E_PERSON_STATUS");
        expect(first[1]).toContain('{ status: "ACTIVE", "include-roles": false }');
        expect(others).toEqual([]);
        // The list of the active people already answers it.
        expect(await found('status: "ACTIVE"', body), body).toEqual([]);
      }
      // A task has a status of the same name.
      expect(await found('status: "ALL"', 'task.status === "ACTIVE"')).toEqual([]);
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
        "  const start = midnight();\n  const shift = { start };\n  const at = shift.start + 9 * HOUR;",
        "  const { start } = ctx.days(day);\n  const shift = { start };\n  const at = Date.parse(shift.start) + 9 * HOUR;",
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
      const { findings, escapes } = await report(`  const end = ctx.now();
  const shift = { end };
  let started = 0;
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
    shift.end + 9 * HOUR,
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

  it("says where a report has its IDs, and on whose clock an invoice takes its hours", async () => {
    const stub = await stubOf(["reports.summary", "invoiceItems.import", "invoices.get"]);
    expect(stub).toContain('The ID of a group is String(group._id ?? "")');
    expect(stub).toContain(
      "Clockify reads the digits of from and to on the clock of the user whose token",
    );
    expect(stub).toContain("`${period.from}T00:00:00Z`");
  });

  it("says at the call that a new entry or expense without billable is not billable", async () => {
    const said = "without billable as not billable, also on a billable project";
    for (const [name, record] of [
      ["timeEntries.create", "an entry"],
      ["timeEntries.createForUser", "an entry"],
      ["expenses.create", "an expense"],
    ] as const)
      expect(await stubOf([name]), name).toContain(`Clockify saves ${record} ${said}`);
    expect(await stubOf(["timeEntries.get", "expenses.get"])).not.toContain("as not billable");
  });

  it("says at the call that the amount of an expense is in major units, and nowhere that all amounts are in minor units", async () => {
    const lines = (await stubOf(["expenses.create", "expenses.update", "workspaces.get"])).split(
      "\n",
    );
    const below = (call: string) => lines[lines.findIndex((line) => line.includes(call)) + 1];
    for (const name of ["create", "update"])
      expect(below(`ctx.clockify.expenses.${name}(`)).toContain(
        "amount: in major units, 12.5 is 12.50; in a category with a unit price, the number of units.",
      );
    expect(below("await workspaceCurrency(")).toContain(
      "The `amount` of an expense that you write is in major units: 50 is 50.00.",
    );
    expect((await readFile(resolve(kit, "../llms.txt"), "utf8")).replace(/\s+/g, " ")).toContain(
      "The `amount` of an expense that you write is in major units, and its `total` in minor units",
    );
    for (const part of ["src", "skill"]) {
      const folder = resolve(kit, "../create-clockify-addon", part);
      for (const name of await readdir(folder, { recursive: true }))
        if (/\.(?:md|mjs|ts)$/.test(name))
          expect(await readFile(join(folder, name), "utf8"), name).not.toMatch(
            /\b(?:all|clockify|each|every) amounts?\b[^.]*\bminor units?\b/i,
          );
    }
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
        `import { action, dayWindow, entryFingerprint, webhook, ${Object.keys(helperExamples).join(", ")} } from "../src/define";`,
        "declare const userId: string, projectId: string;",
        "declare const entry: { id: string; userId: string; timeInterval: { start: string } };",
        ...examples,
        `void (async () => { ${seenExample} void seen; });`,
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
      const host: ts.CompilerHost = compilerHost(ts, kit, options);
      const getSourceFile = host.getSourceFile.bind(host);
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
    [
      ["local-time.md", "work-shifts.md"],
      ["viewerCalendar(", "workedDays(", "workShifts("],
    ],
    [
      ["stop-timer.md"],
      ["stopTimer(", '"other-stopped"', "Date.parse(timeInterval.start) + LONGEST"],
    ],
    [
      ["outside-service.md", "send-message.md", "typed-address.md"],
      ["ctx.deliver(", ".fetch(address, {", "hook.problem(", "ctx.secrets.put("],
    ],
  ])(
    "%s recommends a spec and handlers that pass verify",
    async (names, calls) => {
      const pages = names.map((name) =>
        readFile(resolve(kit, "../create-clockify-addon/skill/references", name), "utf8"),
      );
      const recipe = (await Promise.all(pages)).join("\n");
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
      // Where a page draws the form for an action itself, the recipe asks for this step.
      if (recipe.includes("Run `npm run regenerate`")) await generateFromSpec({ directory });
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

describe("a CSV file that the code writes itself", () => {
  const file = (answer: string) => `import {
  csv,
  httpResponse,
} from "@apet97/clockify-addon-sdk/define";
import type { ViewHandler } from "../generated/handlers.js";

const handler: ViewHandler<"${view}"> = async (ctx) => {
  const rows = [["note"], [ctx.request.path]];
  const body = rows.map((row) => row.join(",")).join("\\n");
  const headers = new Headers();
${answer}
};
export default handler;
export const unused = [csv, httpResponse];
`;
  const report = async (answer: string) =>
    checkAddonScopes({ directory: await addon([], file(answer)) });

  it(
    "is refused, because a text such as =1+1 runs in a spreadsheet, unless a comment gives a reason",
    async () => {
      const own =
        '  return httpResponse({ status: 200, headers: { "content-type": "text/csv" }, body });';
      for (const answer of [
        own,
        '  return new Response(body, { headers: { "Content-Type": `text/csv; charset=utf-8` } });',
        '  headers.set("content-type", "text/csv; charset=utf-8");\n  return new Response(body, { headers });',
      ])
        expect(
          (await report(answer)).findings.map(({ code }) => code),
          answer,
        ).toEqual(["E_RAW_CSV"]);
      const result = verify(await addon([], file(own)));
      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(/E_RAW_CSV .*src\/handlers\/.*csv\(header, rows\)/);

      const reason = "each cell is a number";
      const accepted = await report(`  // raw-csv: ${reason}\n${own}`);
      expect(accepted.findings).toEqual([]);
      expect(accepted.escapes).toMatchObject([{ code: "E_RAW_CSV", reason }]);
      for (const answer of [
        '  return csv(["note"], rows);',
        '  if (ctx.request.headers["content-type"] === "text/csv") return "sent";\n  headers.set("accept", "text/csv");\n  return body;',
      ])
        expect((await report(answer)).findings, answer).toEqual([]);
    },
    timeoutMs,
  );
});

describe("a time as text that becomes a number", () => {
  const compared = (
    body: string,
  ) => `import { clockHourIn, dayWindow, json } from "@apet97/clockify-addon-sdk/define";
import { dayIn, localPeriod, startOfDayIn } from "@apet97/clockify115-sdk/dates";
import type { ViewHandler } from "../generated/handlers.js";

const day = "2026-12-04";
const zone = "America/New_York";
const opening = (hour: number) => clockHourIn(day, hour, zone);

const handler: ViewHandler<"${view}"> = async (ctx) => {
${body}
  return json({ open, all: [opening, dayWindow, dayIn, localPeriod, startOfDayIn] });
};
export default handler;
`;
  const report = async (body: string) =>
    checkAddonScopes({ directory: await addon([], compared(body)) });

  it(
    "rejects each way, also through a name and a function of the project",
    async () => {
      const missed: string[] = [];
      for (const body of [
        "  const open = ctx.now() >= +clockHourIn(day, 15, zone);",
        "  const open = ctx.now() >= Number(opening(15));",
        "  const from = opening(15);\n  const open = ctx.now() >= +from;",
        "  const open = ctx.now() >= +startOfDayIn(day, zone);",
        "  const open = ctx.now() < +localPeriod(day, { timeZone: zone }).end;",
        "  const { start } = dayWindow(day, day, zone);\n  const open = ctx.now() >= +start;",
        "  const open = ctx.now() >= Number(ctx.days(day).start);",
        "  const open = 0 < +dayIn(ctx.now(), zone);",
        "  const open = 0 < +new Date(ctx.now()).toISOString();",
        "  let from = opening(15);\n  if (zone) from = opening(16);\n  const open = ctx.now() >= +from;",
        '  let from = opening(15);\n  const open = ctx.now() >= +from;\n  from = "20261204";\n  void from;',
      ]) {
        const codes = (await report(body)).findings.map(({ code }) => code);
        if (codes.join() !== "E_TIME_TEXT") missed.push(body);
      }
      expect(missed).toEqual([]);
      const result = verify(
        await addon([], compared("  const open = ctx.now() >= +clockHourIn(day, 15, zone);")),
      );
      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(
        /E_TIME_TEXT .*\+clockHourIn\(day, 15, zone\) at src\/handlers\/.*Date\.parse\(text\)/,
      );
    },
    timeoutMs,
  );

  it(
    "accepts a parsed time, a part of a day and the number in another text",
    async () => {
      const { findings } = await report(`  let compact = dayIn(ctx.now(), zone);
  compact = compact.replaceAll("-", "");
  let hour = new Date(ctx.now()).toISOString();
  hour = hour.slice(11, 13);
  let { start } = localPeriod(day, { timeZone: zone });
  start = start.slice(11, 13);
  const parts: number[] = [];
  let rest = opening(15);
  while (rest) {
    if (parts.length) parts.push(Number(rest));
    rest = rest.slice(11, 13);
  }
  const open = [
    Number(compact),
    Number(hour),
    Number(start),
    parts.length,
    ctx.now() >= Date.parse(clockHourIn(day, 15, zone)),
    +new Date(opening(15)),
    Number(dayIn(ctx.now(), zone).slice(0, 4)),
    +day.slice(8),
    Number("12"),
    clockHourIn(day, 9, zone) < clockHourIn(day, 15, zone),
  ];`);
      expect(findings).toEqual([]);
    },
    timeoutMs,
  );
});
