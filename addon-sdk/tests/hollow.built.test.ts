import { spawnSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { checkAddonScopes } from "../../create-clockify-addon/src/index.mjs";
import { generated, handlerFile, ready, readinessTimeoutMs } from "./readiness-projects";

type At = (name: string) => string;
type Files = Readonly<Record<string, string>>;

const cli = resolve(
  import.meta.dirname,
  "../../create-clockify-addon/bin/create-clockify-addon.mjs",
);
const write = (files: Files) => async (at: At) => {
  for (const [name, text] of Object.entries(files)) await writeFile(at(name), text);
};
const base = {
  specVersion: 2,
  key: "hollow",
  name: "Hollow",
  runtime: "node",
  store: "sqlite",
} as const;
const define = (names: string) => `import { ${names} } from "@apet97/clockify-addon-sdk/define";\n`;
/** For an action that no page has: who calls it. */
const calledBy = "A script of the team calls it.";
const pageHandler = (body: string, content: string) =>
  handlerFile(
    "Component",
    "components.panel",
    `${body}
  return defineComponent({ ...page("components.panel"), body: html\`<p>\${${content}}</p>\` })(ctx);`,
    `import { html } from "@apet97/clockify-addon-sdk/ui/blocks";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import { page } from "../generated/pages.js";
`,
  );
const panel = "src/handlers/components.panel.ts";
const nightly = "src/handlers/jobs.nightly.ts";

describe("an add-on that does nothing", () => {
  it(
    "fails the strict check on every stub that needs code, and lists it as pending before",
    async () => {
      const spec = {
        ...base,
        components: { panel: { type: "sidebar" }, menu: { type: "widget", actions: { go: {} } } },
        actions: { save: { calledBy } },
        views: { total: {} },
        webhooks: { projects: { events: "NEW_PROJECT" } },
        jobs: { nightly: { concurrency: "one-per-workspace", every: "day" } },
        lifecycle: { installed: {} },
      };
      const { directory, at } = await generated(spec);
      // A stub with an edited comment is still the stub.
      const save = at("src/handlers/actions.save.ts");
      await writeFile(save, `// TODO: save the rule.\n${await readFile(save, "utf8")}`);
      const stubs = async () =>
        (await checkAddonScopes({ directory }))!.findings
          .filter(({ code }) => code === "E_HANDLER_STUB")
          .map(({ item }) => item)
          .sort();
      expect(await stubs()).toEqual([
        "actions.save",
        "components.menu.actions.go",
        "components.panel",
        "jobs.nightly",
        "views.total",
        "webhooks.projects",
      ]);
      const check = (...flags: string[]) =>
        spawnSync(process.execPath, [cli, "--check", ...flags], {
          cwd: directory,
          encoding: "utf8",
        });
      const strict = check("--strict");
      expect(strict.status).toBe(1);
      expect(strict.stderr).toContain(
        "E_HANDLER_STUB actions.save is still the generated stub in src/handlers/actions.save.ts, so it does nothing. Implement it, or remove it from addon.spec.json.",
      );
      const pending = check();
      expect([pending.status, pending.stdout.includes("pending E_HANDLER_STUB")]).toEqual([
        0,
        true,
      ]);

      await writeFile(save, handlerFile("Action", "actions.save", "return { at: ctx.now() };"));
      expect(await stubs()).not.toContain("actions.save");
    },
    readinessTimeoutMs,
  );

  it(
    "fails on a page that shows only its title, also with a view of its own, and on none with a form or a button",
    async () => {
      const titleOnly = async (directory: string) =>
        (await checkAddonScopes({ directory }))!.findings
          .filter(({ code, item }) => code === "E_HANDLER_STUB" && /^components\.\w+$/.test(item!))
          .map(({ message }) => message);
      const { directory, at } = await generated({
        ...base,
        components: {
          panel: { type: "sidebar", accessLevel: "ADMINS", views: { total: {} } },
          empty: { type: "sidebar", uses: ["workspaces.get"] },
          button: { type: "widget", actions: { go: {} } },
          form: { type: "widget", actions: { save: { body: { name: "string" } } } },
        },
      });
      const text = (id: string) =>
        `components.${id} shows only its title, because src/handlers/components.${id}.ts is still the generated stub. Write the page, or remove it from components in addon.spec.json when only the route is needed: a view and an action work without a page.`;
      expect(await titleOnly(directory)).toEqual([
        `${text("panel")} Its own views and actions then move to \`views\` and \`actions\` at the top of the spec, each with the accessLevel of the page.`,
        text("empty"),
      ]);
      await writeFile(at(panel), pageHandler("", "ctx.now()"));
      expect(await titleOnly(directory)).toEqual([text("empty")]);

      // The generated page draws the form of an action that belongs to no page.
      const { directory: other } = await generated({
        ...base,
        components: { panel: { type: "sidebar" } },
        actions: { save: { body: { name: "string" } } },
      });
      expect(await readFile(join(other, panel), "utf8")).toContain("form({");
      expect(await titleOnly(other)).toEqual([]);
    },
    readinessTimeoutMs,
  );

  const refusing = {
    ...base,
    actions: { save: { calledBy, body: { name: "string" } } },
    jobs: { nightly: { concurrency: "one-per-workspace", every: "day", uses: ["users.list"] } },
    migrations: [
      {
        version: 1,
        statements: ["rules", "sent", "seen"].map(
          (name) => `CREATE TABLE ${name} (workspace_id TEXT NOT NULL, id TEXT NOT NULL)`,
        ),
      },
    ],
  };
  const files = {
    "src/handlers/actions.save.ts": handlerFile(
      "Action",
      "actions.save",
      'throw new HttpError(400, "Not today.");',
      define("HttpError"),
    ),
    // The bug sits behind the first check, which a fresh installation never passes.
    [nightly]: handlerFile(
      "Job",
      "jobs.nightly",
      `if (!(await ctx.storage.get("rules", "main"))) return;
  await ctx.clockify.users.list({ "page-size": 1 });
  throw new Error("Never seen.");`,
    ),
  };

  it(
    "says that an action never succeeded, that a job never called Clockify and that no row was deleted",
    async () => {
      const { report, found } = await ready(refusing, write(files));
      expect(report.ready).toBe(false);
      expect(found("routes.success")).toMatchObject({
        status: "fail",
        message: expect.stringContaining("Routes: POST /actions/save (400 Not today.)."),
      });
      expect(found("jobs.work")).toMatchObject({
        status: "warn",
        message: expect.stringContaining("nightly (it called none of users.list)."),
      });
      expect(found("lists.complete")).toMatchObject({
        status: "warn",
        message: expect.stringContaining(
          "This run never called these lists of `uses`, so nothing shows that the add-on reads them to the end: users.list.",
        ),
      });
      expect(found("lifecycle.cleanup")).toMatchObject({
        status: "warn",
        message: expect.stringContaining("rows from rules, sent, seen"),
      });
    },
    readinessTimeoutMs,
  );
});

describe("a workspace with records in it", () => {
  const people = (body: string, uses: string[]) =>
    ready(
      {
        ...base,
        jobs: { nightly: { concurrency: "one-per-workspace", every: "day", uses } },
      },
      write({ [nightly]: handlerFile("Job", "jobs.nightly", body, define("listAll")) }),
    );

  it(
    "names a list of which the add-on read the first page only",
    async () => {
      const uses = ["users.list"];
      const [first, all] = await Promise.all([
        people('await ctx.clockify.users.list({ "page-size": 10 });', uses),
        people("await listAll(ctx.clockify.users.list, {});", uses),
      ]);
      expect(first.found("lists.complete")).toMatchObject({
        status: "warn",
        message: expect.stringContaining("users.list (page 1, in job nightly)."),
      });
      expect(all.found("lists.complete")?.status).toBe("pass");
      expect(all.report.ready).toBe(true);
    },
    readinessTimeoutMs,
  );

  it(
    "fails a job that breaks on a person with one manager or on a long timer",
    async () => {
      const [manager, timer] = await Promise.all([
        people(
          `for (const user of await listAll(ctx.clockify.users.list, {})) {
    const managers = await ctx.clockify.users.findUserTeamManagers({ userId: user.id! });
    if (managers.length === 1) throw new Error("One manager.");
  }`,
          ["users.list", "users.findUserTeamManagers"],
        ),
        people(
          `const timers = await listAll(ctx.clockify.timeEntries.listInProgress, {});
  if (timers.some((timer) => ctx.now() - Date.parse(timer.timeInterval!.start!) > 12 * 3_600_000))
    throw new Error("A long timer.");`,
          ["timeEntries.listInProgress"],
        ),
      ]);
      for (const { found } of [manager, timer])
        expect(found("jobs.schedules")).toMatchObject({
          status: "fail",
          message: "These scheduled jobs did not succeed: nightly.",
        });
    },
    readinessTimeoutMs,
  );
});

it(
  "fails an add-on that breaks on wrong input, an outage and a record that is gone",
  async () => {
    const { report, found } = await ready(
      {
        ...base,
        components: { panel: { type: "sidebar", uses: ["workspaces.get"] } },
        actions: { save: { calledBy } },
        webhooks: { projects: { events: "PROJECT_UPDATED", uses: ["projects.get"] } },
        outside: {
          mail: { address: { url: "https://mail.invalid/send" }, sends: ["the name of a person"] },
        },
      },
      write({
        [panel]: pageHandler(
          `const asked = ctx.request.query?.get("day");
  const day = new Date(asked ?? ctx.now()).toISOString();
  const workspace = await ctx.clockify.workspaces.get().catch(() => undefined);
  const name = (workspace as { name: string }).name;`,
          "name + day",
        ),
        "src/handlers/actions.save.ts": handlerFile(
          "Action",
          "actions.save",
          `const { name = "none" } = ctx.body as { name?: string };
  // The check calls this action. Nothing of it may leave the machine.
  const sent = await ctx.outside.mail.fetch("", { method: "POST", body: name });
  return { sent: sent.ok };`,
        ),
        "src/handlers/webhooks.projects.ts": handlerFile(
          "Webhook",
          "webhooks.projects",
          `const project = await ctx.clockify.projects.get({ projectId: ctx.payload.id });
  await ctx.storage.put("projects", ctx.payload.id, project.name);`,
        ),
      }),
    );
    expect(report.ready).toBe(false);
    expect(found("routes.success")?.status).toBe("pass");
    const wrong = found("input.wrong");
    expect(wrong?.status).toBe("fail");
    expect(wrong?.message).toContain("POST /actions/save with null as its body");
    expect(wrong?.message).toContain("GET /components/panel with words in its query");
    expect(found("pages.outage")).toMatchObject({
      status: "fail",
      message: expect.stringContaining("/components/panel while Clockify answers 429 (router: "),
    });
    expect(found("webhooks")).toMatchObject({
      status: "fail",
      message: "These deliveries fail: PROJECT_UPDATED about a record that is gone (500).",
    });
  },
  readinessTimeoutMs,
);

it(
  "accepts a scheduled job that the installation or a webhook started first",
  async () => {
    const spec = {
      ...base,
      webhooks: { projects: { events: "PROJECT_UPDATED", uses: ["projects.get"] } },
      lifecycle: { installed: {} },
      jobs: {
        nightly: { concurrency: "one-per-workspace", every: "day", uses: ["workspaces.get"] },
        weekly: { concurrency: "one-per-workspace", every: "day", uses: ["workspaces.get"] },
      },
    };
    const work = (id: string) =>
      handlerFile("Job", id, "return (await ctx.clockify.workspaces.get()).name;");
    const files = {
      [nightly]: work("jobs.nightly"),
      "src/handlers/jobs.weekly.ts": work("jobs.weekly"),
      "src/handlers/lifecycle.installed.ts": handlerFile(
        "Lifecycle",
        "lifecycle.installed",
        'await ctx.jobs.start("nightly", { subjectId: "nightly" });',
      ),
      "src/handlers/webhooks.projects.ts": handlerFile(
        "Webhook",
        "webhooks.projects",
        `await ctx.clockify.projects.get({ projectId: ctx.payload.id }).catch(() => undefined);
  await ctx.jobs.start("weekly");`,
      ),
    };
    const { report, found } = await ready(spec, write(files));
    expect(found("jobs.schedules")?.status).toBe("pass");
    expect(found("jobs.work")?.status).toBe("pass");
    expect(report.checks.filter(({ status }) => status === "fail")).toEqual([]);

    const { directory, at } = await generated(spec);
    await write(files)(at);
    const e2e = spawnSync(
      process.execPath,
      ["--import", "tsx", "--test", "tests/addon.e2e.test.ts"],
      { cwd: directory, encoding: "utf8" },
    );
    expect(e2e.stdout + e2e.stderr).toContain("pass 1");
    expect(e2e.status).toBe(0);

    // The same test sends each event about a record that is gone too.
    await writeFile(
      at("src/handlers/webhooks.projects.ts"),
      handlerFile(
        "Webhook",
        "webhooks.projects",
        "await ctx.clockify.projects.get({ projectId: ctx.payload.id });",
      ),
    );
    const gone = spawnSync(
      process.execPath,
      ["--import", "tsx", "--test", "tests/addon.e2e.test.ts"],
      { cwd: directory, encoding: "utf8" },
    );
    expect(gone.stdout).toContain("PROJECT_UPDATED about a record that is gone returned 500");
  },
  readinessTimeoutMs,
);

it(
  "accepts the generated webhook stub, which lets Clockify send a new entry that it does not find again",
  async () => {
    // currentRecord throws for a new record that is not there, on purpose, so no check may send such a delivery.
    const spec = {
      ...base,
      webhooks: {
        entries: {
          events: ["NEW_TIME_ENTRY", "TIMER_STOPPED", "TIME_ENTRY_UPDATED"],
          uses: ["timeEntries.get"],
        },
      },
    };
    const { directory, at } = await generated(spec);
    expect(await readFile(at("src/handlers/webhooks.entries.ts"), "utf8")).toContain(
      "await deliveredEntry(ctx.clockify, ctx)",
    );
    const { stdout, stderr } = spawnSync(
      process.execPath,
      ["--import", "tsx", "--test", "tests/addon.e2e.test.ts"],
      { cwd: directory, encoding: "utf8" },
    );
    expect(stdout + stderr).toContain("pass 1");
    expect((await ready(spec)).found("webhooks")?.status).toBe("pass");
  },
  readinessTimeoutMs,
);

it(
  "names an action that needs fields which its button does not send",
  async () => {
    const page = { type: "sidebar", label: "Notes" };
    const code = {
      "src/handlers/components.panel.actions.addNote.ts": handlerFile(
        "Action",
        "components.panel.actions.addNote",
        'const { text } = readBody({ text: "string" }, ctx.body);\n  return { message: text };',
        define("readBody"),
      ),
    };
    const undeclared = await ready(
      { ...base, components: { panel: { ...page, actions: { addNote: {} } } } },
      write(code),
    );
    expect(undeclared.found("pages.buttons")).toMatchObject({
      status: "fail",
      message: expect.stringContaining(
        "in its handler: components.panel.actions.addNote (400 text: Enter a value.).",
      ),
    });
    expect(undeclared.report.ready).toBe(false);
    // The declared field takes the button away, and the generated page draws a form.
    const declared = await ready(
      {
        ...base,
        components: { panel: { ...page, actions: { addNote: { body: { text: "string" } } } } },
      },
      write({
        "src/handlers/components.panel.actions.addNote.ts": handlerFile(
          "Action",
          "components.panel.actions.addNote",
          "return { message: ctx.body.text };",
        ),
      }),
    );
    expect(declared.found("pages.buttons")).toMatchObject({
      status: "pass",
      message: expect.stringContaining("filled in the forms of components.panel.actions.addNote."),
    });
    expect(declared.report.checks.filter(({ status }) => status === "fail")).toEqual([]);
  },
  readinessTimeoutMs,
);
