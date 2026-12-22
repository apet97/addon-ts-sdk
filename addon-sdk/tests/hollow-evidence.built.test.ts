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
/** For an action that no page has: who calls it. */
const calledBy = "A script of the team calls it.";
/** Its example is no answer that the handlers can read. */
const rates = {
  address: { url: "https://rates.example" },
  reads: ["the exchange rates of today"],
  answers: { "": {} },
};
const files = (all: Record<string, string>) => async (at: At) => {
  for (const [name, text] of Object.entries(all)) await writeFile(at(name), text);
};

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
  "finds a stub that only has another comment, also at the end of a line",
  async () => {
    const { directory, at } = await generated({ ...base, actions: { save: { calledBy } } });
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
  "names the form of a link that nobody wrote, also when the page of the link calls what both list",
  async () => {
    const { directory, at } = await generated({
      ...base,
      links: { review: { title: "Review", uses: ["workspaces.get"], submit: true } },
    });
    const findings = async () =>
      (await checkAddonScopes({ directory }))!.findings.map(({ code, item }) => [code, item]);
    // Two stubs are one finding for each operation that they list.
    expect(await findings()).toEqual([
      ["E_OPERATION_UNUSED", "links.review"],
      ["E_SCOPE_UNUSED", "WORKSPACE_READ"],
    ]);
    await writeFile(
      at("src/handlers/links.review.ts"),
      handlerFile(
        "Link",
        "links.review",
        "return html`<p>${(await ctx.clockify.workspaces.get()).name}</p>`;",
        'import { html } from "@apet97/clockify-addon-sdk/ui/blocks";\n',
      ),
    );
    expect(await findings()).toEqual([["E_HANDLER_STUB", "links.review.submit"]]);
  },
  readinessTimeoutMs,
);

it(
  "counts a route that answers a test of the project with success, however the test calls it",
  async () => {
    const spec = {
      ...base,
      views: { imports: { path: "/api/imports" } },
      actions: {
        undo: { calledBy, path: "/api/imports/:id/undo" },
        add: { calledBy, body: { name: "string" } },
      },
    };
    const handlers = {
      "src/handlers/views.imports.ts": handlerFile("View", "views.imports", "return [];"),
      "src/handlers/actions.add.ts": handlerFile(
        "Action",
        "actions.add",
        `if (ctx.body.name !== "first") throw new HttpError(400, "Name it first.");
  await ctx.storage.put("imports", "i1", true);
  return { id: "i1" };`,
        define,
      ),
      "src/handlers/actions.undo.ts": handlerFile(
        "Action",
        "actions.undo",
        `if (!(await ctx.storage.get("imports", ctx.params.id)))
    throw new HttpError(404, "No such import.");
  return { undone: true };`,
        define,
      ),
    };
    /** `press` hides the path from a reader of the text. */
    const test = (calls: string) => `import assert from "node:assert/strict";
import { test } from "node:test";
import { startTwin } from "./twin.js";

test("imports", async (t) => {
  const twin = await startTwin(t);
  const press = async (name: string, body = {}) =>
    (await twin.call(["/api/imports", name].join("/"), { method: "POST", body })).status;
  const add = async (name: string) =>
    (await twin.call("/actions/add", { method: "POST", body: { name } })).status;
  ${calls}
});
`;
    const [refusals, successes] = await Promise.all([
      ready(
        spec,
        files({
          ...handlers,
          "tests/import.test.ts": test(`assert.equal(await add("second"), 400);
  assert.equal(await press("i1/undo"), 404);`),
        }),
      ),
      ready(
        spec,
        files({
          ...handlers,
          "tests/import.test.ts": test(`assert.equal(await add("first"), 200);
  assert.equal(await press("i1/undo"), 200);`),
        }),
      ),
    ]);
    // A test that calls the routes and never sees them work shows nothing.
    expect(refusals.report.ready).toBe(false);
    expect(refusals.found("routes.success")).toMatchObject({
      status: "fail",
      message: expect.stringContaining(
        "no test of the project got one. Routes: POST /api/imports/:id/undo (404 No such import.), POST /actions/add (400 Name it first.).",
      ),
    });
    expect(successes.found("routes.success")).toMatchObject({
      status: "pass",
      message: expect.stringContaining(
        "only in the project's own tests: POST /api/imports/:id/undo, POST /actions/add.",
      ),
    });
    expect(successes.report.ready).toBe(true);
  },
  readinessTimeoutMs,
);

it(
  "accepts an add-on that needs a real answer of an outside service, reads a variable and survives an outage",
  async () => {
    const { report, found } = await ready(
      {
        ...base,
        components: { panel: { type: "sidebar", uses: ["workspaces.get"] } },
        actions: { send: { calledBy }, report: { calledBy } },
        webhooks: { projects: { events: "PROJECT_UPDATED" } },
        variables: { REPORT_NAME: { type: "text", description: "The name of the report." } },
        outside: {
          mail: { address: { url: "https://mail.example/v1" }, sends: ["the name of the report"] },
          rates,
        },
      },
      files({
        // Each of these calls is sent again after a pause while Clockify fails.
        ...panel(
          "for (let read = 0; read < 12; read++) await ctx.clockify.workspaces.get().catch(() => undefined);",
        ),
        "src/handlers/actions.send.ts": handlerFile(
          "Action",
          "actions.send",
          `const reply = await ctx.outside.mail.fetch("messages", { method: "POST", body: ctx.variables.REPORT_NAME });
  const { id } = (await reply.json()) as { id?: string };
  if (!id) throw new HttpError(503, "The mail service took no message.");
  return { id };`,
          define,
        ),
        "src/handlers/actions.report.ts": handlerFile(
          "Action",
          "actions.report",
          "return { name: ctx.variables.REPORT_NAME };",
        ),
        "src/handlers/webhooks.projects.ts": handlerFile(
          "Webhook",
          "webhooks.projects",
          `const reply = await ctx.outside.rates.fetch("latest");
  const { rates } = (await reply.json()) as { rates: { USD: number } };
  await ctx.storage.put("rates", "latest", rates.USD);`,
        ),
        "tests/send.test.ts":
          'export const sent = (twin: { call(path: string, options: object): unknown }) => twin.call("/actions/send", { method: "POST" });\n',
      }),
    );
    expect(report.checks.filter(({ status }) => status === "fail")).toEqual([]);
    expect(found("routes.success")).toMatchObject({
      status: "warn",
      message: expect.stringContaining(
        "POST /actions/send (503 it needs a real answer of outside.mail (POST /v1/messages): give an example in `answers` of the service)",
      ),
    });
    expect(found("input.wrong")?.status).toBe("pass");
    expect(found("pages.outage")?.status).toBe("pass");
    expect(found("performance")?.status).toBe("pass");
    expect(found("webhooks")).toMatchObject({
      status: "warn",
      message: expect.stringContaining(
        "PROJECT_UPDATED about a record that is gone (500): it needs a real answer of outside.rates (GET /latest)",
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
        webhooks: { projects: { events: "NEW_PROJECT" } },
        outside: { rates },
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
        ...panel(`const reply = await ctx.outside.rates.fetch("latest");
  const { rates } = (await reply.json()) as { rates: { USD: number } };
  await ctx.storage.put("rates", "latest", rates.USD);`),
        "src/handlers/webhooks.projects.ts": handlerFile(
          "Webhook",
          "webhooks.projects",
          'await ctx.db.run({ sql: "INSERT INTO held (workspace_id, id) VALUES (?, ?)", params: [ctx.workspaceId, ctx.payload.id] });',
        ),
      }),
    );
    expect(report.checks.filter(({ status }) => status === "fail")).toEqual([]);
    expect(found("components.render")).toMatchObject({
      status: "warn",
      message: expect.stringContaining(
        "/components/panel: it needs a real answer of outside.rates (GET /latest)",
      ),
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
              uses: [
                "invoices.list",
                "timeOff.list",
                "timeOffPolicies.list",
                "expenseCategories.list",
                "holidays.list",
              ],
            },
          },
        },
        files({ "src/handlers/jobs.nightly.ts": handlerFile("Job", "jobs.nightly", body) }),
      );
    const page = (number: number) => `
  await ctx.clockify.invoices.list({ page: ${number}, "page-size": 50 });
  await ctx.clockify.timeOff.list({ page: ${number}, pageSize: 50 });
  await ctx.clockify.timeOffPolicies.list({ page: ${number}, "page-size": 50 });`;
    // Clockify answers all holidays at once, so nobody can read a part of them.
    const short = `await ctx.clockify.expenseCategories.list({});
  await ctx.clockify.holidays.list({});`;
    const [first, all] = await Promise.all([
      list(page(1) + short),
      list(page(1) + page(2) + short),
    ]);
    const { status, message } = first.found("lists.complete")!;
    expect(status).toBe("warn");
    for (const operation of ["invoices.list", "timeOff.list", "timeOffPolicies.list"])
      expect(message).toContain(`${operation} (page 1, in job nightly)`);
    expect(all.found("lists.complete")).toMatchObject({
      status: "warn",
      message:
        "The emulator holds one page or less of these lists, so nothing shows that the add-on reads them to the end: expenseCategories.list.",
    });
  },
  readinessTimeoutMs,
);
