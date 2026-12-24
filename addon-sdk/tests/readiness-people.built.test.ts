import { writeFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { handlerFile, ready, readinessTimeoutMs } from "./readiness-projects";

/**
 * Two pages with the hours of a week: one asks for the entries of each person, the other for one report. A job reads each
 * person three times every 5 minutes.
 */
const spec = {
  specVersion: 2,
  key: "two-totals",
  name: "Two totals",
  runtime: "node",
  store: "sqlite",
  components: {
    each: {
      type: "sidebar",
      label: "Each person",
      accessLevel: "ADMINS",
      uses: ["users.list", "timeEntries.listForUser"],
    },
    report: {
      type: "reports.tab",
      label: "One report",
      accessLevel: "ADMINS",
      uses: ["reports.summary"],
    },
  },
  jobs: { watch: { every: "5 minutes", uses: ["users.list", "memberProfiles.get"] } },
} as const;

const page = (name: string, imports: string, total: string) => `${imports}
import { html } from "@apet97/clockify-addon-sdk/ui/blocks";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import type { ComponentHandler } from "../generated/handlers.js";
import { page } from "../generated/pages.js";

const handler: ComponentHandler<"components.${name}"> = async (ctx) => {
  const day = new Date(ctx.now()).toISOString().slice(0, 10);
  ${total}
  return defineComponent({
    ...page("components.${name}"),
    body: html\`<p>\${hours.toFixed(2)} hours</p>\`,
  })(ctx);
};
export default handler;
`;

it(
  "names a page and a job that ask Clockify for each of 300 people, and not a page that takes a report",
  async () => {
    const { report, found } = await ready(spec, async (at) => {
      await writeFile(
        at("src/handlers/jobs.watch.ts"),
        handlerFile(
          "Job",
          "jobs.watch",
          `for (const { id: userId } of await listAll(ctx.clockify.users.list, {}))
    for (let read = 0; read < 3; read++) await ctx.clockify.memberProfiles.get({ userId });`,
          'import { listAll } from "@apet97/clockify-addon-sdk/define";\n',
        ),
      );
      await writeFile(
        at("src/handlers/components.each.ts"),
        page(
          "each",
          'import { dayWindow, entryHours, timeEntriesIn } from "@apet97/clockify-addon-sdk/define";',
          `let hours = 0;
  for await (const entry of timeEntriesIn(ctx.clockify, dayWindow(day), { types: ["REGULAR"] }))
    hours += entryHours(entry);`,
        ),
      );
      await writeFile(
        at("src/handlers/components.report.ts"),
        page(
          "report",
          'import { reportTotals, summaryFilter } from "@apet97/clockify115-sdk/reports";',
          `const [total] = reportTotals(
    await ctx.clockify.reports.summary({
      dateRangeStart: \`\${day}T00:00:00.000Z\`,
      dateRangeEnd: \`\${day}T23:59:59.999Z\`,
      amountShown: "HIDE_AMOUNT",
      summaryFilter: summaryFilter(["USER"]),
    }),
  );
  const hours = (total?.totalTime ?? 0) / 3600;`,
        ),
      );
    });
    expect(report.checks.filter(({ status }) => status === "fail")).toEqual([]);
    expect(found("jobs.requests")).toMatchObject({
      status: "warn",
      message: expect.stringMatching(
        /: watch \(9\d\d requests in one run, at least 18 seconds\)\.$/,
      ),
    });
    expect(found("pages.people")).toMatchObject({
      status: "warn",
      message: expect.stringMatching(
        /^In a workspace with 300 people [^:]*: GET \/components\/each \(30\d requests, at least 6 seconds\)\.$/,
      ),
    });
  },
  readinessTimeoutMs,
);
