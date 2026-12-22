import { writeFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { handlerFile, ready, readinessTimeoutMs } from "./readiness-projects";

type At = (name: string) => string;

/**
 * An add-on that does nothing until an admin saves a form: the list of clients comes from Clockify, the month and the
 * address have a format, the job works on the saved rows, and each row has a button.
 */
const mails = {
  specVersion: 2,
  key: "client-mails",
  name: "Client mails",
  runtime: "node",
  store: "sqlite",
  components: {
    panel: {
      type: "sidebar",
      accessLevel: "ADMINS",
      uses: ["clients.list"],
      actions: {
        save: {
          uses: ["clients.list"],
          body: {
            mail: "string",
            client: "string",
            month: "string",
            email: "string",
            hours: "number",
            monthly: "boolean",
          },
        },
        remove: { body: { mail: "string" } },
      },
    },
  },
  jobs: {
    collect: { concurrency: "one-per-workspace", every: "hour", uses: ["projects.list"] },
  },
  migrations: [
    {
      version: 1,
      statements: [
        "CREATE TABLE mails (workspace_id TEXT NOT NULL, mail_id TEXT NOT NULL, client_id TEXT NOT NULL, month TEXT NOT NULL, email TEXT NOT NULL, hours REAL NOT NULL, projects INTEGER, PRIMARY KEY (workspace_id, mail_id))",
      ],
    },
  ],
} as const;

const define = 'import { listAll } from "@apet97/clockify-addon-sdk/define";\n';
const panel = handlerFile(
  "Component",
  "components.panel",
  `const clients = await listAll(ctx.clockify.clients.list, { archived: false });
  const rows = await ctx.db.run({
    sql: "SELECT mail_id, client_id, projects FROM mails WHERE workspace_id = ? ORDER BY mail_id",
    params: [ctx.workspaceId],
  });
  return defineComponent({
    ...page("components.panel"),
    body: [
      form({
        id: "mail",
        action: "/actions/save",
        submit: "Save",
        values: {},
        fields: [
          hidden({ id: "mail", value: "new" }),
          dropdown({
            id: "client",
            name: "Client",
            value: "",
            required: true,
            allowedValues: clients.map(({ id }) => id),
            labels: Object.fromEntries(clients.map(({ id, name }) => [id, name])),
          }),
          text({ id: "month", name: "Month", value: "", required: true }),
          text({ id: "email", name: "Send to", value: "", required: true }),
          number({ id: "hours", name: "Hours", value: 0, fractions: true, required: true }),
          checkbox({ id: "monthly", name: "Send every month", value: false }),
        ],
      }),
      table({
        caption: "Mails",
        rows,
        key: (row) => String(row.mail_id),
        empty: "No mail yet.",
        columns: [
          { label: "Client", value: (row) => String(row.client_id), rowHeader: true },
          { label: "Projects", value: (row) => String(row.projects ?? "Not counted") },
          {
            label: "Remove",
            value: (row) =>
              form({
                id: "remove-" + String(row.mail_id),
                action: "/actions/remove",
                submit: "Remove",
                fields: [hidden({ id: "mail", value: String(row.mail_id) })],
                values: { mail: String(row.mail_id) },
              }),
          },
        ],
      }),
    ],
  })(ctx);`,
  `import { checkbox, dropdown, listAll, number, text } from "@apet97/clockify-addon-sdk/define";
import { form, hidden, table } from "@apet97/clockify-addon-sdk/ui/blocks";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import { page } from "../generated/pages.js";
`,
);
const save = handlerFile(
  "Action",
  "components.panel.actions.save",
  `const { mail, client, month, email, hours, monthly } = ctx.body;
  if (!/^\\d{4}-\\d{2}$/.test(month)) throw new FormError({ month: "Enter a month as YYYY-MM." });
  if (!/^\\S+@\\S+$/.test(email)) throw new FormError({ email: "Enter one mail address." });
  if (!monthly) throw new FormError({ monthly: "Select this box." });
  const clients = await listAll(ctx.clockify.clients.list, { archived: false });
  if (mail !== "new" || !clients.some(({ id }) => id === client))
    throw new FormError({ client: "Select a client." });
  await ctx.db.run({
    sql: "INSERT INTO mails (workspace_id, mail_id, client_id, month, email, hours) VALUES (?, ?, ?, ?, ?, ?)",
    params: [ctx.workspaceId, crypto.randomUUID(), client, month, email, hours],
  });
  return { message: "Saved." };`,
  `${define}import { FormError } from "@apet97/clockify-addon-sdk/ui/blocks";\n`,
);
/** The action behind the button of a row. `before` runs when the row exists. */
const remove = (before = "") =>
  handlerFile(
    "Action",
    "components.panel.actions.remove",
    `const key = [ctx.workspaceId, ctx.body.mail];
  const [row] = await ctx.db.run({
    sql: "SELECT mail_id FROM mails WHERE workspace_id = ? AND mail_id = ?",
    params: key,
  });
  if (!row) throw new HttpError(404, "This mail no longer exists.");
  ${before}
  await ctx.db.run({ sql: "DELETE FROM mails WHERE workspace_id = ? AND mail_id = ?", params: key });
  return { message: "Removed." };`,
    'import { HttpError } from "@apet97/clockify-addon-sdk/define";\n',
  );
/** The job that counts the projects of each mail. `before` runs when there is a mail. */
const collect = (before = "") =>
  handlerFile(
    "Job",
    "jobs.collect",
    `const mails = await ctx.db.run({
    sql: "SELECT mail_id FROM mails WHERE workspace_id = ?",
    params: [ctx.workspaceId],
  });
  if (!mails.length) return { mails: 0 };
  ${before}
  const projects = (await listAll(ctx.clockify.projects.list, { archived: false })).length;
  await ctx.db.run({
    sql: "UPDATE mails SET projects = ? WHERE workspace_id = ?",
    params: [projects, ctx.workspaceId],
  });
  return { mails: mails.length };`,
    define,
  );
/** A test that calls each action, so that no check fails because a route has only its generated test. */
const calls = `import assert from "node:assert/strict";
import { test } from "node:test";
import { startTwin } from "./twin.js";

test("the actions refuse an empty form", async (t) => {
  const twin = await startTwin(t);
  for (const path of ["/actions/save", "/actions/remove"])
    assert.equal((await twin.call(path, { method: "POST", body: {} })).status, 400);
});
`;
const files = (changed: Readonly<Record<string, string>> = {}) => {
  const all = {
    "components.panel": panel,
    "components.panel.actions.save": save,
    "components.panel.actions.remove": remove(),
    "jobs.collect": collect(),
    ...changed,
  };
  return async (at: At) => {
    for (const [name, text] of Object.entries(all))
      await writeFile(at(`src/handlers/${name}.ts`), text);
    await writeFile(at("tests/mails.test.ts"), calls);
  };
};

it(
  "fills and sends the form of a page, runs the job on what it saved and presses the button of the new row",
  async () => {
    const { report, found, status } = await ready(mails, files());
    expect(report.checks.filter(({ status }) => status === "fail")).toEqual([]);
    expect(found("routes.success")).toMatchObject({
      status: "pass",
      message: expect.stringContaining("sent the forms of the pages"),
    });
    expect(found("pages.buttons")).toMatchObject({ status: "pass" });
    expect(status).toMatchObject({
      "jobs.work": "pass",
      "lifecycle.cleanup": "pass",
      "lists.complete": "pass",
    });
  },
  readinessTimeoutMs,
);

it(
  "fails a button of a row and a job that break as soon as somebody saved something",
  async () => {
    const [button, job] = await Promise.all([
      ready(
        mails,
        files({
          "components.panel.actions.remove": remove(
            'throw new Error("The table has no such column.");',
          ),
        }),
      ),
      ready(mails, files({ "jobs.collect": collect('throw new Error("The job never works.");') })),
    ]);
    expect(button.found("routes.success")).toMatchObject({
      status: "fail",
      message: expect.stringContaining("POST /actions/remove (500"),
    });
    expect(button.report.ready).toBe(false);
    expect(job.found("jobs.schedules")).toMatchObject({
      status: "fail",
      message: "These scheduled jobs did not succeed: collect.",
    });
    expect(job.report.ready).toBe(false);
  },
  readinessTimeoutMs,
);
