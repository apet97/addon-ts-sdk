import { describe, expect, it } from "vitest";
import { jobFile, jobFindings } from "./job-findings";

/** Gives the findings about half-read lists of a job with this code. */
const addon = () =>
  jobFindings(
    "E_FIRST_PAGE",
    [
      "expenses.list",
      "holidays.list",
      "invoices.filter",
      "invoices.list",
      "projects.list",
      "reports.detailed",
      "tags.list",
      "timeEntries.listForUser",
      "timeOff.list",
      "users.list",
    ],
    `import { listAll } from "@apet97/clockify-addon-sdk/define";
import { iterPages, mapPage, type PaginatedRequest } from "@apet97/clockify115-sdk/iter";
import { detailedFilter, runTimeReport } from "@apet97/clockify115-sdk/reports";
void [listAll, iterPages, mapPage, detailedFilter, runTimeReport];`,
    `  const userId = "5eed00000000000000000003";
  const days = { dateRangeStart: "2026-12-01T00:00:00Z", dateRangeEnd: "2026-12-07T23:59:59Z", timeZone: "UTC" };`,
  );

describe("the check of a list that comes in pages", { timeout: 300_000 }, () => {
  it("rejects a direct call whose further pages nobody reads, and names what reads them all", async () => {
    const report = await addon();
    const { findings } = await report(
      'const projects = await ctx.clockify.projects.list({ "page-size": 50 });\n  void projects;',
    );
    const at = `${jobFile}:11`;
    expect(findings).toEqual([
      {
        code: "E_FIRST_PAGE",
        item: "jobs.sync",
        operation: "projects.list",
        at,
        message:
          `jobs.sync reads one page of projects.list at ${at}, and no code asks for the next one. Clockify's rows do ` +
          "not say that there are more, so the add-on misses them without an error. Read the whole list with await " +
          'listAll(ctx.clockify.projects.list, { … }) from "@apet97/clockify-addon-sdk/define". If one page is enough, ' +
          "write a // first-page: <reason> comment above the line.",
      },
    ]);
    for (const [wrong, lib] of [
      ["await ctx.clockify.tags.list();"],
      ["await ctx.clockify.tags.list({ page: 1, archived: false });"],
      // Through a name, a function of the project and a constant.
      [
        "const request = { page: FIRST };\n  await ctx.clockify.tags.list(request);",
        "const FIRST = 1;",
      ],
      [
        'await named(ctx.clockify, { "page-size": 200 });',
        `const named = (clockify: Clockify, request: { "page-size": number }) => clockify.projects.list(request);`,
      ],
    ] as const)
      expect((await report(wrong, lib)).findings, wrong).toHaveLength(1);
    // The answer holds the rows inside an object, so listAll needs mapPage.
    for (const [operation, size, rows] of [
      ["expenses.list", "page-size", "expenses?.expenses"],
      ["invoices.list", "page-size", "invoices"],
      ["invoices.filter", "pageSize", "invoices"],
      ["timeOff.list", "pageSize", "requests"],
    ]) {
      const { message } = (await report(`await ctx.clockify.${operation}({});`)).findings[0]!;
      const whole = /await (listAll\(.*\))\. listAll comes from/.exec(message)?.[1];
      expect(whole).toBe(
        `listAll(({ page, "page-size": size }: PaginatedRequest) => mapPage(ctx.clockify.${operation}({ …, page, ` +
          `"${size}": size }), (answer) => answer.${rows} ?? []))`,
      );
      // The code of the advice passes the check.
      const { findings } = await report(`void (await ${whole!.replace("…, ", "")});`);
      expect(findings, operation).toEqual([]);
    }
    // A report with pages is a list, and its page has another place in the request.
    for (const wrong of [
      "await ctx.clockify.reports.detailed({ ...days, detailedFilter: { page: 1, pageSize: 200 } });",
      "await ctx.clockify.reports.detailed({ ...days, detailedFilter: detailedFilter({ page: 1, pageSize: 200 }) });",
      // The fields of a body may also stand inside `body`, and the stub of a handler shows them there.
      "await ctx.clockify.reports.detailed({ body: { ...days, detailedFilter: { page: 1, pageSize: 200 } } });",
      // The helper of the client gives the function the request that it got.
      `const request = { ...days, detailedFilter: detailedFilter({ page: 1, pageSize: 200 }) };
  await runTimeReport(request, (sent) => ctx.clockify.reports.detailed(sent));`,
    ])
      expect((await report(wrong)).findings[0]?.message, wrong).toContain(
        "Ask for detailedFilter.page 2, 3 and so on, until a page has fewer rows than detailedFilter.pageSize. " +
          "Its totals cover all pages: for them alone, ask for one row.",
      );
  });

  it("accepts a list that a helper or the code itself reads to the end, and a look for one record", async () => {
    const report = await addon();
    for (const [right, lib] of [
      ["void (await listAll(ctx.clockify.projects.list, { archived: false }));"],
      [
        `for await (const { items } of iterPages((page: PaginatedRequest) => ctx.clockify.users.list({ ...page, status: "ALL" }), {})) void items;`,
      ],
      [
        "for await (const { items } of iterPages(readUsers(ctx.clockify), {})) void items;",
        `type Users = Parameters<Clockify["users"]["list"]>[0];
const readUsers = (clockify: Clockify) => (request: Users) => clockify.users.list(request);`,
      ],
      [
        "for (let page = 1; page < 100; page++) if ((await ctx.clockify.tags.list({ page })).length < 50) break;",
      ],
      // The first request shows how many rows there are, and a loop asks for the rest.
      [
        `const first = await ctx.clockify.reports.detailed({ ...days, detailedFilter: { page: 1, pageSize: 200 } });
  const pages = Math.ceil((first.timeentries?.length ?? 0) / 200);
  for (let page = 2; page <= pages; page++)
    await ctx.clockify.reports.detailed({ ...days, detailedFilter: detailedFilter({ page, pageSize: 200 }) });`,
      ],
      // An agent wrote this loop in the benchmark, with the body as the stub shows it.
      [
        `for (let page = 1; ; page++) {
    const { timeentries } = await ctx.clockify.reports.detailed({
      body: { ...days, detailedFilter: { page, pageSize: 200 } },
    });
    if (!timeentries?.length) break;
  }`,
      ],
      [
        "await ctx.clockify.reports.detailed({ body: { ...days, detailedFilter: { page: 1, pageSize: 1 } } });",
      ],
      // Only the totals, the newest entry, the one timer of a person, and the records with one exact name.
      [
        "await ctx.clockify.reports.detailed({ ...days, detailedFilter: { page: 1, pageSize: 1 } });",
      ],
      [
        `await counted(ctx.clockify, { ...days, detailedFilter: detailedFilter({ page: 1, pageSize: 1 }) });`,
        `type Report = Parameters<Clockify["reports"]["detailed"]>[0];
const counted = (clockify: Clockify, request: Report) =>
  runTimeReport(request, async (sent) => clockify.reports.detailed(sent));`,
      ],
      ['await ctx.clockify.timeEntries.listForUser({ userId, "page-size": 1 });'],
      ['await ctx.clockify.timeEntries.listForUser({ userId, "in-progress": true });'],
      ['await ctx.clockify.tags.list({ name: "Check", "strict-name-search": true });'],
      // Recorded: the holidays come as one list, whatever the page size says.
      ["await ctx.clockify.holidays.list({});"],
    ] as const)
      expect((await report(right, lib)).findings, right).toEqual([]);
  });

  it("accepts one page under a comment with a reason, and lists it", async () => {
    const report = await addon();
    const { findings, escapes } = await report(
      `// first-page: the page shows the ten newest projects
  await ctx.clockify.projects.list({ "page-size": 10, "sort-column": "ID", "sort-order": "DESCENDING" });`,
    );
    expect(findings).toEqual([]);
    expect(escapes).toEqual([
      expect.objectContaining({
        operation: "projects.list",
        reason: "the page shows the ten newest projects",
      }),
    ]);
  });
});
