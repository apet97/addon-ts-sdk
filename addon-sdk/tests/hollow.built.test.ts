import { spawnSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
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
        actions: { save: {} },
        views: { total: {} },
        webhooks: { entries: { events: "NEW_TIME_ENTRY" } },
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
        "webhooks.entries",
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

  const refusing = {
    ...base,
    actions: { save: { body: { name: "string" } } },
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
  await ctx.clockify.users.list({});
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
      expect(found("lifecycle.cleanup")).toMatchObject({
        status: "warn",
        message: expect.stringContaining("rows from rules, sent, seen"),
      });
    },
    readinessTimeoutMs,
  );

  it(
    "accepts an action that only a test of the project shows",
    async () => {
      const { report, found } = await ready(refusing, async (at) => {
        await write(files)(at);
        await writeFile(
          at("tests/save.test.ts"),
          'export const saved = (twin: { call(path: string, options: object): unknown }) => twin.call("/actions/save", { method: "POST" });\n',
        );
      });
      expect(found("routes.success")?.status).toBe("warn");
      expect(report.ready).toBe(true);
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
  "fails an add-on that breaks on wrong input, a malformed variable, an outage and a record that is gone",
  async () => {
    const { report, found } = await ready(
      {
        ...base,
        components: { panel: { type: "sidebar", uses: ["workspaces.get"] } },
        actions: { save: {} },
        webhooks: { entries: { events: "TIME_ENTRY_UPDATED", uses: ["timeEntries.get"] } },
      },
      write({
        [panel]: pageHandler(
          `const mail = new URL(process.env.MAIL_API_URL ?? "https://mail.example/send");
  const asked = ctx.request.query?.get("day");
  const day = new Date(asked ?? ctx.now()).toISOString();
  const workspace = await ctx.clockify.workspaces.get().catch(() => undefined);
  const name = (workspace as { name: string }).name;`,
          "name + day + mail.host",
        ),
        "src/handlers/actions.save.ts": handlerFile(
          "Action",
          "actions.save",
          `const { name = "none" } = ctx.body as { name?: string };
  // The check calls this action. Nothing of it may leave the machine.
  const sent = await fetch("https://mail.invalid/send", { method: "POST", body: name });
  return { sent: sent.ok };`,
        ),
        "src/handlers/webhooks.entries.ts": handlerFile(
          "Webhook",
          "webhooks.entries",
          `const entry = await ctx.clockify.timeEntries.get({ timeEntryId: ctx.payload.id });
  await ctx.storage.put("entries", ctx.payload.id, entry.description);`,
        ),
      }),
    );
    expect(report.ready).toBe(false);
    expect(found("routes.success")?.status).toBe("pass");
    const wrong = found("input.wrong");
    expect(wrong?.status).toBe("fail");
    expect(wrong?.message).toContain("POST /actions/save with null as its body");
    expect(wrong?.message).toContain("GET /components/panel with words in its query");
    expect(found("operator.variables")).toMatchObject({
      status: "fail",
      message: expect.stringContaining("GET /components/panel with a malformed MAIL_API_URL."),
    });
    expect(found("pages.outage")).toMatchObject({
      status: "fail",
      message: expect.stringContaining("/components/panel while Clockify answers 429 (router: "),
    });
    expect(found("webhooks")).toMatchObject({
      status: "fail",
      message: "These deliveries fail: TIME_ENTRY_UPDATED about a record that is gone (500).",
    });
  },
  readinessTimeoutMs,
);

it(
  "accepts a scheduled job that the installation or a webhook started first",
  async () => {
    const spec = {
      ...base,
      webhooks: { entries: { events: "NEW_TIME_ENTRY" } },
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
      "src/handlers/webhooks.entries.ts": handlerFile(
        "Webhook",
        "webhooks.entries",
        'await ctx.jobs.start("weekly");',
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
      at("src/handlers/webhooks.entries.ts"),
      handlerFile(
        "Webhook",
        "webhooks.entries",
        'if (!ctx.payload.id.startsWith("5eed") && !ctx.payload.id.startsWith("000000000000000000001")) throw new Error("Gone.");',
      ),
    );
    const gone = spawnSync(
      process.execPath,
      ["--import", "tsx", "--test", "tests/addon.e2e.test.ts"],
      { cwd: directory, encoding: "utf8" },
    );
    expect(gone.stdout).toContain("NEW_TIME_ENTRY about a record that is gone returned 500");
  },
  readinessTimeoutMs,
);
