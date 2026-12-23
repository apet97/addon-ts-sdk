import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { expect, it } from "vitest";
import { project, ready, readinessTimeoutMs } from "./readiness-projects";

const spec = {
  ...project,
  components: undefined,
  webhooks: undefined,
  jobs: undefined,
  lifecycle: undefined,
  settings: { kind: "hosted" },
  actions: { save: { accessLevel: "ADMINS" } },
  migrations: [
    {
      version: 1,
      statements: [
        "CREATE TABLE hooks (workspace_id TEXT NOT NULL PRIMARY KEY, secret TEXT NOT NULL)",
      ],
    },
  ],
};

const settings = `import { form, secret } from "@apet97/clockify-addon-sdk/ui/blocks";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import type { ComponentHandler } from "../generated/handlers.js";
import { page } from "../generated/pages.js";
import { fields } from "../lib/fields.js";

const handler: ComponentHandler<"settings"> = (ctx) =>
  defineComponent({
    ...page("settings"),
    body: form({ id: "save", action: "/actions/save", fields, submit: "Save" }),
  })(ctx);
export default handler;
`;
/** `parseForm` refuses the form without a region and without a date. */
const fields = `import { dropdown, link } from "@apet97/clockify-addon-sdk/define";
import { date, secret } from "@apet97/clockify-addon-sdk/ui/blocks";
export const fields = [
  link({ id: "url", name: "Webhook URL", value: "", required: true }),
  dropdown({ id: "region", name: "Region", value: "", allowedValues: ["eu", "us"], required: true }),
  { ...date({ id: "from", name: "From" }), required: true },
  secret({ id: "signing", name: "Signing secret", set: false }),
];
`;
const save = (
  keep: string,
  before = "",
) => `import { HttpError } from "@apet97/clockify-addon-sdk/define";
import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import { FormError, parseForm } from "@apet97/clockify-addon-sdk/ui/blocks";
import type { ActionHandler } from "../generated/handlers.js";
import { fields } from "../lib/fields.js";

const handler: ActionHandler<"actions.save"> = async (ctx) => {
  ${before}
  const { signing } = parseForm(fields, ctx.body);
  if (signing.kind === "replace") {
    ${keep}
  }
  return { message: "Saved." };
};
export default handler;
export const run = [sql, HttpError, FormError];
`;

it(
  "finds a plain secret of the first of two forms that share an action",
  async () => {
    const { found } = await ready(
      {
        ...spec,
        migrations: [
          {
            version: 1,
            statements: [
              "CREATE TABLE hooks (workspace_id TEXT NOT NULL PRIMARY KEY, slack TEXT, teams TEXT)",
            ],
          },
        ],
      },
      async (at) => {
        await writeFile(
          at("src/handlers/settings.ts"),
          `import { form, html, secret } from "@apet97/clockify-addon-sdk/ui/blocks";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import type { ComponentHandler } from "../generated/handlers.js";
import { page } from "../generated/pages.js";

const token = (id: string) =>
  form({
    id,
    action: "/actions/save",
    fields: [secret({ id, name: id, set: false })],
    submit: "Save",
  });
const handler: ComponentHandler<"settings"> = (ctx) =>
  defineComponent({
    ...page("settings"),
    body: html\`\${token("teams")}\${token("slack")}\`,
  })(ctx);
export default handler;
`,
        );
        // Each save replaces the row, so the second form removes what the first one stored.
        await writeFile(
          at("src/handlers/actions.save.ts"),
          `import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import type { ActionHandler } from "../generated/handlers.js";

const handler: ActionHandler<"actions.save"> = async (ctx) => {
  // The page of the kit sends each value of a form in a list.
  const [slack, teams] = ["slack", "teams"].map(
    (name) => (ctx.body as Record<string, string[] | undefined>)[name]?.[0],
  );
  if (slack) await ctx.secrets.put("slack", slack);
  await ctx.db!.run(
    sql("INSERT INTO hooks (workspace_id, teams) VALUES (?, ?) ON CONFLICT (workspace_id) DO UPDATE SET teams = excluded.teams", [ctx.workspaceId, teams ?? null]),
  );
  return { message: "Saved." };
};
export default handler;
`,
        );
      },
    );
    const check = found("secrets.stored");
    expect(check?.message).toMatch(
      /\(teams of \/actions\/save, slack of \/actions\/save\).*plain text in hooks\./,
    );
    expect(check?.status).toBe("fail");
  },
  readinessTimeoutMs,
);

it(
  "blames the add-on for nothing that a typed example causes",
  async () => {
    const { found } = await ready(
      { ...spec, actions: { save: { accessLevel: "ADMINS", uses: ["projects.list"] } } },
      async (at) => {
        await mkdir(dirname(at("src/lib/fields.ts")), { recursive: true });
        await writeFile(at("src/lib/fields.ts"), fields);
        await writeFile(at("src/handlers/settings.ts"), settings);
        // Only a complete form gets as far as this call. No recording asks for the expenses of a list of projects.
        await writeFile(
          at("src/handlers/actions.save.ts"),
          save('await ctx.clockify.projects.list({ "expense-limit": 5 });'),
        );
      },
    );
    expect(found("secrets.stored")).toMatchObject({ status: "warn" });
    for (const id of ["errors", "twin.refusals"])
      expect(found(id), id).toMatchObject({ status: "pass" });
  },
  readinessTimeoutMs,
);

it.each([
  [
    "fail",
    "in the JSON storage too",
    'await ctx.storage.put("hooks", "calendar", signing.secret);',
  ],
  ["pass", "with ctx.secrets only", ""],
])(
  "answers %s for the address of a calendar that the add-on reads first and keeps %s",
  async (status, _where, also) => {
    const answers = { "": "BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n" };
    const calendar = { address: { typedBy: "ADMINS" }, reads: ["the events"], answers };
    const { found } = await ready({ ...spec, outside: { calendar } }, async (at) => {
      await mkdir(dirname(at("src/lib/fields.ts")), { recursive: true });
      await writeFile(at("src/lib/fields.ts"), fields);
      await writeFile(at("src/handlers/settings.ts"), settings);
      await writeFile(
        at("src/handlers/actions.save.ts"),
        save(`const { calendar } = ctx.outside;
    const problem = calendar.problem(signing.secret);
    if (problem) throw new FormError({ signing: problem });
    const answer = await calendar.fetch(signing.secret);
    if (!(await answer.text()).startsWith("BEGIN:VCALENDAR"))
      throw new FormError({ signing: "There is no calendar at this address." });
    await ctx.secrets.put("signing", signing.secret);
    ${also}`),
      );
    });
    expect(found("secrets.stored")?.status, found("secrets.stored")?.message).toBe(status);
  },
  readinessTimeoutMs,
);

it.each([
  [
    "fail",
    "a table",
    save(
      'await ctx.db!.run(sql("INSERT INTO hooks (workspace_id, secret) VALUES (?, ?)", [ctx.workspaceId, signing.secret]));',
    ),
    /signing of \/actions\/save.*plain text in hooks\. Keep it with ctx\.secrets\.put/,
  ],
  [
    "fail",
    "the JSON storage",
    save('await ctx.storage.put("hooks", "secret", signing.secret);'),
    /plain text in clockify_addon_data/,
  ],
  [
    "pass",
    "ctx.secrets",
    save('await ctx.secrets.put("signing", signing.secret);'),
    /No page and no table holds a typed secret/,
  ],
  [
    "warn",
    "an action that refuses the example",
    save("", "if (ctx.workspaceId) throw new HttpError(409, 'Not now.');"),
    /did not accept an example secret in signing of \/actions\/save/,
  ],
])(
  "answers %s for a typed secret in %s",
  async (status, _where, action, message) => {
    const { found } = await ready(spec, async (at) => {
      await mkdir(dirname(at("src/lib/fields.ts")), { recursive: true });
      await writeFile(at("src/lib/fields.ts"), fields);
      await writeFile(at("src/handlers/settings.ts"), settings);
      await writeFile(at("src/handlers/actions.save.ts"), action);
    });
    const check = found("secrets.stored");
    expect(check?.status).toBe(status);
    expect(check?.message).toMatch(message);
    expect(found("logs.redacted")?.status).toBe("pass");
  },
  readinessTimeoutMs,
);

it(
  "fails when a page shows a saved secret, which every other admin can then read",
  async () => {
    const { found } = await ready(spec, async (at) => {
      await mkdir(dirname(at("src/lib/fields.ts")), { recursive: true });
      await writeFile(at("src/lib/fields.ts"), fields);
      await writeFile(
        at("src/handlers/settings.ts"),
        settings
          .replace("form, secret", "form, html")
          .replace(
            "= (ctx) =>\n  defineComponent",
            '= async (ctx) => {\n  const saved = await ctx.secrets.get("signing");\n  return defineComponent',
          )
          .replace("body: form(", "body: html`<p>${saved}</p>${form(")
          .replace('submit: "Save" }),', 'submit: "Save" })}`,')
          .replace("})(ctx);", "})(ctx);\n};"),
      );
      await writeFile(
        at("src/handlers/actions.save.ts"),
        save('await ctx.secrets.put("signing", signing.secret);'),
      );
    });
    expect(found("secrets.stored")).toMatchObject({
      status: "fail",
      message: expect.stringMatching(/signing of \/actions\/save.*GET \/settings/),
    });
  },
  readinessTimeoutMs,
);
