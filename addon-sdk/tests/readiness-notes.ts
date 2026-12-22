import { writeFile } from "node:fs/promises";
import { handlerFile, ready } from "./readiness-projects";

/** An add-on that keeps notes about clients, lists them on its page, and mails them each hour. */
const notes = {
  specVersion: 2,
  key: "client-notes",
  name: "Client notes",
  runtime: "node",
  store: "sqlite",
  outside: {
    mail: { address: { variable: "MAIL_API_URL" }, sends: ["the notes about each client"] },
  },
  decisions: {
    "delivery.lostAnswer": {
      choice: "leave",
      by: "answered",
      reason: "The office reads the next mail.",
    },
  },
  components: {
    panel: {
      type: "sidebar",
      accessLevel: "ADMINS",
      uses: ["clients.list"],
      actions: {
        add: { uses: ["clients.list"], body: { client: "string", text: "string" } },
      },
    },
  },
  jobs: { send: { concurrency: "one-per-workspace", every: "hour" } },
  lifecycle: { deleted: {} },
  migrations: [
    {
      version: 1,
      statements: [
        "CREATE TABLE notes (workspace_id TEXT NOT NULL, client_id TEXT NOT NULL, client_name TEXT NOT NULL, text TEXT NOT NULL, PRIMARY KEY (workspace_id, client_id))",
        "CREATE TABLE last_note (name TEXT NOT NULL PRIMARY KEY, workspace_id TEXT NOT NULL, text TEXT NOT NULL)",
      ],
    },
  ],
} as const;

const define =
  'import { dropdown, HttpError, listAll, text } from "@apet97/clockify-addon-sdk/define";\n';
const rows = `const rows = await ctx.db.run({
    sql: "SELECT client_name, text FROM notes WHERE workspace_id = ? ORDER BY client_name",
    params: [ctx.workspaceId],
  });`;
const handlers = {
  "components.panel": handlerFile(
    "Component",
    "components.panel",
    `const clients = await listAll(ctx.clockify.clients.list, { archived: false });
  ${rows}
  return defineComponent({
    ...page("components.panel"),
    body: [
      form({
        id: "add",
        action: "/actions/add",
        submit: "Add",
        values: {},
        fields: [
          dropdown({ id: "client", name: "Client", value: "", allowedValues: clients.map(({ id }) => id), required: true }),
          text({ id: "text", name: "Note", value: "", required: true }),
        ],
      }),
      html\`<ul>\${rows.map((row) => html\`<li title="\${String(row.client_name)}">\${String(row.client_name)}: \${String(row.text)}</li>\`)}</ul>\`,
    ],
  })(ctx);`,
    `${define.replace("HttpError, ", "")}import { form, html } from "@apet97/clockify-addon-sdk/ui/blocks";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import { page } from "../generated/pages.js";
`,
  ),
  "components.panel.actions.add": handlerFile(
    "Action",
    "components.panel.actions.add",
    `const clients = await listAll(ctx.clockify.clients.list, { archived: false });
  const client = clients.find(({ id }) => id === ctx.body.client);
  if (!client) throw new HttpError(400, "Select a client.");
  await ctx.db.run({
    sql: "INSERT INTO notes (workspace_id, client_id, client_name, text) VALUES (?, ?, ?, ?) ON CONFLICT (workspace_id, client_id) DO UPDATE SET text = excluded.text",
    params: [ctx.workspaceId, client.id, client.name, ctx.body.text],
  });
  return { message: "Added." };`,
    define.replace("dropdown, ", "").replace(", text", ""),
  ),
  "jobs.send": handlerFile(
    "Job",
    "jobs.send",
    `${rows}
  if (!rows.length) return;
  const { status } = await ctx.deliver("mail", {
    id: \`notes-\${rows.length}\`,
    to: "/messages",
    body: {
      to: "office@example.invalid",
      html: html\`<ul>\${rows.map((row) => html\`<li>\${String(row.client_name)}: \${String(row.text)}</li>\`)}</ul>\`.value,
    },
  });
  return { mail: status };`,
    'import { html } from "@apet97/clockify-addon-sdk/ui/blocks";\n',
  ),
  "lifecycle.deleted": handlerFile("Lifecycle", "lifecycle.deleted", ""),
};

/** Check this add-on, with each text of `mistakes` in the place of the right one. */
export async function readyNotes(...mistakes: readonly (readonly [string, string])[]) {
  const changed = mistakes.map(() => false);
  const result = await ready(notes, async (at) => {
    for (const [name, right] of Object.entries(handlers)) {
      let code = right;
      mistakes.forEach(([from, to], index) => {
        if (!code.includes(from)) return;
        changed[index] = true;
        code = code.replaceAll(from, to);
      });
      await writeFile(at(`src/handlers/${name}.ts`), code);
    }
  });
  if (changed.includes(false)) throw new Error("A mistake of the test fits no text of the add-on.");
  return result;
}
