import { writeFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { handlerFile, ready, readinessTimeoutMs } from "./readiness-projects";

type At = (name: string) => string;

/** An add-on that gives a client a link to a page of its own, where the client can leave a word. */
const shares = {
  specVersion: 2,
  key: "client-links",
  name: "Client links",
  runtime: "node",
  store: "sqlite",
  components: {
    panel: {
      type: "sidebar",
      accessLevel: "ADMINS",
      uses: ["clients.list"],
      actions: { share: { uses: ["clients.list"], body: { client: "string" } } },
    },
  },
  links: { client: { title: "Your hours", submit: true } },
  migrations: [
    {
      version: 1,
      statements: [
        "CREATE TABLE shares (workspace_id TEXT NOT NULL, client_id TEXT NOT NULL, word TEXT, PRIMARY KEY (workspace_id, client_id))",
      ],
    },
  ],
} as const;

const blocks = (names: string) =>
  `import { ${names} } from "@apet97/clockify-addon-sdk/ui/blocks";\n`;
const define = (names: string) => `import { ${names} } from "@apet97/clockify-addon-sdk/define";\n`;
const panel = (made: boolean) =>
  handlerFile(
    "Component",
    "components.panel",
    `const clients = await listAll(ctx.clockify.clients.list, { archived: false });
  const rows = await ctx.db.run({
    sql: "SELECT client_id FROM shares WHERE workspace_id = ? ORDER BY client_id",
    params: [ctx.workspaceId],
  });
  const links = [];
  for (const row of rows)
    links.push(${made ? 'await ctx.links.url("client", { subject: String(row.client_id) })' : "String(row.client_id)"});
  return defineComponent({
    ...page("components.panel"),
    body: [
      form({
        id: "share",
        action: "/actions/share",
        submit: "Share",
        fields: [
          dropdown({ id: "client", name: "Client", value: "", allowedValues: clients.map(({ id }) => id), required: true }),
        ],
      }),
      html\`<p>\${links.join(" ")}</p>\`,
    ],
  })(ctx);`,
    `${define("dropdown, listAll")}${blocks("form, html")}import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import { page } from "../generated/pages.js";
`,
  );
const share = handlerFile(
  "Action",
  "components.panel.actions.share",
  `const clients = await listAll(ctx.clockify.clients.list, { archived: false });
  if (!clients.some(({ id }) => id === ctx.body.client)) throw new HttpError(400, "Select a client.");
  await ctx.db.run({
    sql: "INSERT INTO shares (workspace_id, client_id) VALUES (?, ?) ON CONFLICT DO NOTHING",
    params: [ctx.workspaceId, ctx.body.client],
  });
  return { message: "Shared." };`,
  define("HttpError, listAll"),
);
const opened = `const [row] = await ctx.db.run({
    sql: "SELECT word FROM shares WHERE workspace_id = ? AND client_id = ?",
    params: [ctx.workspaceId, ctx.subject],
  });
  if (!row) throw new HttpError(410, "This page is no longer shared.");`;
const field =
  'text({ id: "word", name: "Your question", value: "", description: "End it with a question mark, such as Why?" })';
const link = (before = "") =>
  handlerFile(
    "Link",
    "links.client",
    `${before}
  ${opened}
  return html\`<p>\${String(row.word ?? "No question yet.")}</p>\${form({
    id: "ask",
    action: ctx.request.path,
    submit: "Ask",
    fields: [${field}],
  })}\`;`,
    define("HttpError, text") + blocks("form, html"),
  );
const submit = (before = "") =>
  handlerFile(
    "LinkSubmit",
    "links.client.submit",
    `const { word } = parseForm([${field}], ctx.body);
  if (!word.endsWith("?")) throw new FormError({ word: "End it with a question mark, such as Why?" });
  ${opened}
  ${before}
  await ctx.db.run({
    sql: "UPDATE shares SET word = ? WHERE workspace_id = ? AND client_id = ?",
    params: [word, ctx.workspaceId, ctx.subject],
  });
  return { message: "Asked." };`,
    define("HttpError, text") + blocks("FormError, parseForm"),
  );
const files =
  (changed: Readonly<Record<string, string>> = {}) =>
  async (at: At) => {
    const all = {
      "components.panel": panel(true),
      "components.panel.actions.share": share,
      "links.client": link(),
      "links.client.submit": submit(),
      ...changed,
    };
    for (const [name, text] of Object.entries(all))
      await writeFile(at(`src/handlers/${name}.ts`), text);
  };

it(
  "opens a link that the add-on made, without a login, and fills in the form of its page",
  async () => {
    const [right, silent] = await Promise.all([
      ready(shares, files()),
      ready(shares, files({ "components.panel": panel(false) })),
    ]);
    expect(right.report.checks.filter(({ status }) => status === "fail")).toEqual([]);
    expect(right.found("links.open")).toMatchObject({
      status: "pass",
      message:
        "Each link page opens for a person who has only the link, and takes its form (client).",
    });
    expect(silent.found("links.open")).toMatchObject({
      status: "warn",
      message: expect.stringContaining("so nothing shows that they open: client."),
    });
  },
  readinessTimeoutMs,
);

it(
  "warns about an incoming call that nothing tried, until a test of the project sends one with success",
  async () => {
    const incoming = {
      specVersion: 2,
      key: "crm-calls",
      name: "CRM calls",
      runtime: "node",
      store: "sqlite",
      components: { crm: { type: "sidebar", accessLevel: "ADMINS", actions: { connect: {} } } },
      links: { deals: { feed: true, submit: true } },
    };
    const project = (submit: string) => async (at: At) => {
      const connect = "components.crm.actions.connect";
      for (const [name, text] of Object.entries({
        [connect]: handlerFile(
          "Action",
          connect,
          'return { message: await ctx.links.url("deals", { subject: "crm" }) };',
        ),
        "links.deals": handlerFile(
          "Link",
          "links.deals",
          "return json({ ok: true });",
          define("json"),
        ),
        "links.deals.submit": handlerFile("LinkSubmit", "links.deals.submit", submit),
      }))
        await writeFile(at(`src/handlers/${name}.ts`), text);
      await writeFile(
        at("tests/deals.test.ts"),
        `import { test } from "node:test";
import { startTwin } from "./twin.js";
test("a deal comes in", async (t) => {
  const twin = await startTwin(t);
  const { body } = await twin.call("/actions/connect", { method: "POST", body: {} });
  await twin.open((body as { message: string }).message, { id: 7 }).catch(() => undefined);
});
`,
      );
    };
    const [broken, right] = await Promise.all([
      ready(
        incoming,
        project('if (ctx.now() > 0) throw new Error("broken"); return { ok: true };'),
      ),
      ready(incoming, project("return { ok: ctx.body !== undefined };")),
    ]);
    expect(broken.found("links.open")).toMatchObject({
      status: "warn",
      message: expect.stringContaining("cannot know what the sender writes: POST /links/deals."),
    });
    expect(right.found("links.open")).toMatchObject({
      status: "pass",
      message: expect.stringContaining("Your own tests show the calls of another system."),
    });
  },
  readinessTimeoutMs,
);

it(
  "fails a link page that breaks, and one whose form breaks",
  async () => {
    const broken = 'if (ctx.now() > 0) throw new Error("broken page");';
    const [page, form] = await Promise.all([
      ready(shares, files({ "links.client": link(broken) })),
      ready(shares, files({ "links.client.submit": submit(broken) })),
    ]);
    expect(page.found("links.open")).toMatchObject({
      status: "fail",
      message: expect.stringContaining("without a login: GET /links/client (500"),
    });
    expect(form.found("links.open")).toMatchObject({
      status: "fail",
      message: expect.stringContaining("without a login: POST /links/client (500"),
    });
    expect([page.report.ready, form.report.ready]).toEqual([false, false]);
  },
  readinessTimeoutMs,
);
