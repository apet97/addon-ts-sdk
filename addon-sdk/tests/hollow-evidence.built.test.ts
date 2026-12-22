import { readFile, writeFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { checkAddonScopes } from "../../create-clockify-addon/src/index.mjs";
import { generated, handlerFile, ready, readinessTimeoutMs } from "./readiness-projects";

type At = (name: string) => string;
const base = {
  specVersion: 2,
  key: "hollow-evidence",
  name: "Hollow evidence",
  runtime: "node",
  store: "sqlite",
} as const;
const define = 'import { HttpError } from "@apet97/clockify-addon-sdk/define";\n';
const files = (all: Record<string, string>) => async (at: At) => {
  for (const [name, text] of Object.entries(all)) await writeFile(at(name), text);
};

it(
  "finds a stub that only has another comment, also at the end of a line",
  async () => {
    const { directory, at } = await generated({ ...base, actions: { save: {} } });
    const save = at("src/handlers/actions.save.ts");
    const stub = await readFile(save, "utf8");
    await writeFile(save, stub.replace("ok: true });", "ok: true }); // TODO"));
    expect(await readFile(save, "utf8")).not.toBe(stub);
    const report = await checkAddonScopes({ directory });
    expect(report!.findings.map(({ code, item }) => [code, item])).toEqual([
      ["E_HANDLER_STUB", "actions.save"],
    ]);
  },
  readinessTimeoutMs,
);

it(
  "does not take a test of the list for a test of the undo route",
  async () => {
    const spec = {
      ...base,
      views: { imports: { path: "/api/imports" } },
      actions: { undo: { path: "/api/imports/:id/undo" } },
    };
    const handlers = {
      "src/handlers/views.imports.ts": handlerFile("View", "views.imports", "return [];"),
      "src/handlers/actions.undo.ts": handlerFile(
        "Action",
        "actions.undo",
        'throw new HttpError(404, "No such import.");',
        define,
      ),
    };
    const test = (call: string) =>
      `// POST /api/imports/:id/undo\nexport const reply = (twin: { call(path: string, options?: object): unknown }, id: string) => ${call};\n`;
    const [list, undo] = await Promise.all([
      ready(
        spec,
        files({ ...handlers, "tests/import.test.ts": test('twin.call("/api/imports")') }),
      ),
      ready(
        spec,
        files({
          ...handlers,
          "tests/import.test.ts": test(
            'twin.call("/api/imports/" + id + "/undo", { method: "POST" })',
          ),
        }),
      ),
    ]);
    expect(list.report.ready).toBe(false);
    expect(list.found("routes.success")).toMatchObject({
      status: "fail",
      message: expect.stringContaining("Routes: POST /api/imports/:id/undo (404 No such import.)."),
    });
    expect(undo.found("routes.success")?.status).toBe("warn");
    expect(undo.report.ready).toBe(true);
  },
  readinessTimeoutMs,
);

const panel = (body: string) => ({
  "src/handlers/components.panel.ts": handlerFile(
    "Component",
    "components.panel",
    `${body}
  return defineComponent({ ...page("components.panel"), body: html\`<p>Panel</p>\` })(ctx);`,
    `import { html } from "@apet97/clockify-addon-sdk/ui/blocks";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import { page } from "../generated/pages.js";
`,
  ),
});

it(
  "accepts an add-on that says what is missing, needs another service and survives an outage",
  async () => {
    const { report, found } = await ready(
      {
        ...base,
        components: { panel: { type: "sidebar", uses: ["workspaces.get"] } },
        actions: { send: {}, report: {} },
        webhooks: { entries: { events: "NEW_TIME_ENTRY" } },
      },
      files({
        ...panel(
          "for (let read = 0; read < 12; read++) await ctx.clockify.workspaces.get().catch(() => undefined);",
        ),
        "src/handlers/actions.send.ts": handlerFile(
          "Action",
          "actions.send",
          'if (!process.env.MAIL_KEY) throw new HttpError(503, "The operator has not set MAIL_KEY.");\n  return { sent: true };',
          define,
        ),
        "src/handlers/actions.report.ts": handlerFile(
          "Action",
          "actions.report",
          `const url = process.env.REPORT_URL ?? "https://reports.example";
  if (!URL.canParse(url)) throw new HttpError(503, "The operator must set REPORT_URL to a URL.");
  return { url };`,
          define,
        ),
        "src/handlers/webhooks.entries.ts": handlerFile(
          "Webhook",
          "webhooks.entries",
          `const reply = await fetch("https://rates.example/latest");
  if (!reply.ok) return;
  await ctx.storage.put("rates", "latest", await reply.json());`,
        ),
        "tests/send.test.ts":
          'export const sent = (twin: { call(path: string, options: object): unknown }) => twin.call("/actions/send", { method: "POST" });\n',
      }),
    );
    expect(report.checks.filter(({ status }) => status === "fail")).toEqual([]);
    expect(found("routes.success")).toMatchObject({
      status: "warn",
      message: expect.stringContaining(
        "POST /actions/send (503 The operator has not set MAIL_KEY.)",
      ),
    });
    expect(found("input.wrong")?.status).toBe("pass");
    expect(found("operator.variables")?.status).toBe("pass");
    expect(found("pages.outage")?.status).toBe("pass");
    expect(found("webhooks")).toMatchObject({
      status: "warn",
      message: expect.stringContaining(
        "NEW_TIME_ENTRY about a record that is gone (500): it needs an answer of rates.example, which got no request",
      ),
    });
  },
  readinessTimeoutMs,
);

it(
  "warns about a page that needs another service, and names each table without a row",
  async () => {
    const { report, found } = await ready(
      {
        ...base,
        components: { panel: { type: "sidebar" } },
        webhooks: { entries: { events: "NEW_TIME_ENTRY" } },
        migrations: [
          {
            version: 1,
            statements: [
              "CREATE TABLE held (workspace_id TEXT NOT NULL, id TEXT NOT NULL)",
              "CREATE TABLE keyed (workspace_id TEXT NOT NULL, id TEXT NOT NULL)",
              "CREATE TABLE other (workspace TEXT NOT NULL, id TEXT NOT NULL)",
            ],
          },
        ],
      },
      files({
        ...panel('await (await fetch("https://rates.example/latest")).json();'),
        "src/handlers/webhooks.entries.ts": handlerFile(
          "Webhook",
          "webhooks.entries",
          'await ctx.db.run({ sql: "INSERT INTO held (workspace_id, id) VALUES (?, ?)", params: [ctx.workspaceId, ctx.payload.id] });',
        ),
      }),
    );
    expect(report.checks.filter(({ status }) => status === "fail")).toEqual([]);
    expect(found("components.render")).toMatchObject({
      status: "warn",
      message: expect.stringContaining("/components/panel: it needs an answer of rates.example"),
    });
    expect(found("lifecycle.cleanup")).toMatchObject({
      status: "warn",
      message: expect.stringContaining("rows from keyed, other:"),
    });
  },
  readinessTimeoutMs,
);

it(
  "judges lists that answer an object, and names a list that the emulator cannot page through",
  async () => {
    const list = (body: string) =>
      ready(
        {
          ...base,
          minimalSubscriptionPlan: "ENTERPRISE",
          jobs: {
            nightly: {
              concurrency: "one-per-workspace",
              every: "day",
              uses: ["invoices.list", "timeOff.list", "timeOffPolicies.list", "holidays.list"],
            },
          },
        },
        files({ "src/handlers/jobs.nightly.ts": handlerFile("Job", "jobs.nightly", body) }),
      );
    const page = (number: number) => `
  await ctx.clockify.invoices.list({ page: ${number}, "page-size": 50 });
  await ctx.clockify.timeOff.list({ page: ${number}, pageSize: 50 });
  await ctx.clockify.timeOffPolicies.list({ page: ${number}, "page-size": 50 });`;
    const holidays = "await ctx.clockify.holidays.list({});";
    const [first, all] = await Promise.all([
      list(page(1) + holidays),
      list(page(1) + page(2) + holidays),
    ]);
    const { status, message } = first.found("lists.complete")!;
    expect(status).toBe("warn");
    for (const operation of ["invoices.list", "timeOff.list", "timeOffPolicies.list"])
      expect(message).toContain(`${operation} (page 1, in job nightly)`);
    expect(all.found("lists.complete")).toMatchObject({
      status: "warn",
      message:
        "The emulator holds one page or less of these lists, so nothing shows that the add-on reads them to the end: holidays.list.",
    });
  },
  readinessTimeoutMs,
);
