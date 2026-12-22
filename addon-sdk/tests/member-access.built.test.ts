import { writeFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { handlerFile, readinessTimeoutMs, ready } from "./readiness-projects";

const calledBy = "A script of the team calls it.";
const body = { entryId: "string", text: "string" } as const;
const define = (names: string) => `import { ${names} } from "@apet97/clockify-addon-sdk/define";\n`;
const sql = 'import { sql } from "@apet97/clockify-addon-sdk/stores/sql";\n';
const entry =
  "const entry = await ctx.clockify.timeEntries.get({ timeEntryId: ctx.body.entryId });";

/** An action that keeps a note about a time entry. `first` runs before that. */
const note = (id: string, first = "", imports = "") =>
  handlerFile(
    "Action",
    `actions.${id}`,
    `${first}
  await ctx.db!.run(
    sql("INSERT INTO notes (workspace_id, id, user_id, entry_id, text) VALUES (?, ?, ?, ?, ?)", [
      ctx.workspaceId, crypto.randomUUID(), ctx.userId, ctx.body.entryId, ctx.body.text,
    ]),
  );
  return { kept: true };`,
    imports + sql,
  );
const remove = (condition: string, value: string) =>
  handlerFile(
    "Action",
    "actions.remove",
    `await ctx.db!.run(sql("DELETE FROM notes WHERE workspace_id = ? AND id = ?${condition}", [ctx.workspaceId, ctx.params.id!${value}]));
  return { removed: true };`,
    sql,
  );

const spec = {
  specVersion: 2,
  key: "member-access",
  name: "Member access",
  runtime: "node",
  store: "sqlite",
  minimalSubscriptionPlan: "BASIC",
  actions: {
    // The job writes with the rights of the add-on, whoever asked for it.
    rename: { calledBy, body },
    // Nothing asks whether the person may see the entry, or whose note it is.
    note: { calledBy, body },
    remove: { calledBy, path: "/api/notes/:id/remove" },
    // Clockify answers for the person who asks, the handler compares the person, or only admins come in.
    asked: { calledBy, body, uses: ["timeEntries.get"] },
    own: { calledBy, body, uses: ["timeEntries.get"] },
    admins: { calledBy, body, accessLevel: "ADMINS" },
  },
  jobs: { rename: { uses: ["timeEntries.get", "timeEntries.update"] } },
  migrations: [
    {
      version: 1,
      statements: [
        "CREATE TABLE notes (workspace_id TEXT NOT NULL, id TEXT NOT NULL, user_id TEXT NOT NULL, entry_id TEXT NOT NULL, text TEXT NOT NULL, PRIMARY KEY (workspace_id, id))",
      ],
    },
  ],
} as const;

const handlers = {
  "src/handlers/actions.rename.ts": handlerFile(
    "Action",
    "actions.rename",
    'return await ctx.jobs!.start("rename", { data: ctx.body });',
  ),
  "src/handlers/jobs.rename.ts": handlerFile(
    "Job",
    "jobs.rename",
    `const { entryId, text } = ctx.subject.data as { entryId: string; text: string };
  const read = () => ctx.clockify.timeEntries.get({ timeEntryId: entryId });
  await writeOnce(
    (current) =>
      ctx.clockify.timeEntries.update({
        timeEntryId: entryId,
        body: timeEntryUpdate.body(current, { description: text }),
      }),
    { read, readBack: read },
  );`,
    define("writeOnce") + 'import { timeEntryUpdate } from "@apet97/clockify115-sdk/updates";\n',
  ),
  "src/handlers/actions.note.ts": note("note"),
  "src/handlers/actions.remove.ts": remove("", ""),
  "src/handlers/actions.asked.ts": note("asked", entry.replace("const entry = ", "")),
  "src/handlers/actions.own.ts": note(
    "own",
    `${entry}
  if (entry.userId !== ctx.userId) throw new HttpError(403, "This is not your entry.");`,
    define("HttpError"),
  ),
  "src/handlers/actions.admins.ts": note("admins"),
};
const write = (files: Readonly<Record<string, string>>) => async (at: (name: string) => string) => {
  for (const [name, text] of Object.entries(files)) await writeFile(at(name), text);
};

it(
  "names each action with which a plain member changes what belongs to another person",
  async () => {
    const { report, found } = await ready(spec, write(handlers));
    expect(report.ready).toBe(false);
    const access = found("actions.access");
    expect(access?.status).toBe("fail");
    expect(access?.message).toContain(
      "If every member may do this, say why in forOthers of the action in addon.spec.json. Actions: " +
        "POST /actions/rename (timeEntries.update with the rights of the add-on), " +
        "POST /actions/note (a row of notes), " +
        "POST /api/notes/:id/remove (a row of notes).",
    );
  },
  readinessTimeoutMs,
);

it(
  "accepts an action for admins, one that looks at the person, and one with a reason in the spec",
  async () => {
    const { report, found } = await ready(
      {
        ...spec,
        actions: {
          ...spec.actions,
          rename: { ...spec.actions.rename, accessLevel: "ADMINS" },
          note: { ...spec.actions.note, forOthers: "Every member may write a note on any entry." },
        },
      },
      write({
        ...handlers,
        "src/handlers/actions.remove.ts": remove(" AND user_id = ?", ", ctx.userId"),
      }),
    );
    expect(found("actions.access")).toMatchObject({
      status: "pass",
      message: expect.stringContaining("On purpose: POST /actions/note (a row of notes)."),
    });
    expect(report.checks.filter(({ status }) => status === "fail")).toEqual([]);
  },
  readinessTimeoutMs,
);

/** A page lists everybody's notes. Its forms name the fields of the actions, and the spec does not. */
const board = {
  specVersion: 2,
  key: "notes-board",
  name: "Notes board",
  runtime: "node",
  store: "sqlite",
  components: {
    board: { type: "sidebar", actions: { write: {}, rename: {}, remove: {} } },
  },
  migrations: [
    {
      version: 1,
      statements: [
        "CREATE TABLE notes (workspace_id TEXT NOT NULL, id TEXT NOT NULL, user_id TEXT NOT NULL, text TEXT NOT NULL, PRIMARY KEY (workspace_id, id))",
      ],
    },
  ],
} as const;

/** The action of a form on the page. `condition` is the last part of its statement, about the person who asks. */
const change = (id: "rename" | "remove", statement: string, values: string) =>
  handlerFile(
    "Action",
    `components.board.actions.${id}`,
    `const { note, text = [] } = ctx.body as Record<string, string[]>;
  void text;
  const rows = await ctx.db!.run(sql("${statement} RETURNING id", [${values}]));
  if (!rows.length) throw new HttpError(403, "This is not your note.");
  return { message: "Done." };`,
    define("HttpError") + sql,
  );
const boardHandlers = (own: boolean) => {
  const [condition, person] = own ? [" AND user_id = ?", ", ctx.userId"] : ["", ""];
  return {
    "src/handlers/components.board.ts": handlerFile(
      "Component",
      "components.board",
      `const notes = await ctx.db!.run(sql("SELECT id, text FROM notes WHERE workspace_id = ? ORDER BY id", [ctx.workspaceId]));
  const field = (value: string) => text({ id: "text", name: "Text", value, required: true });
  const button = (id: string, submit: string, value: string) => ({
    id: submit + id,
    action: "/actions/" + submit.toLowerCase(),
    submit,
    values: {},
    fields: [hidden({ id: "note", value: id }), ...(value ? [field(value)] : [])],
  });
  return defineComponent({
    ...page("components.board"),
    body: [
      form({ id: "write", action: "/actions/write", submit: "Write", values: {}, fields: [field("")] }),
      table({
        caption: "Notes",
        rows: notes,
        key: (row) => String(row.id),
        empty: "No note yet.",
        columns: [
          { label: "Text", value: (row) => String(row.text), rowHeader: true },
          { label: "Change", value: (row) => form(button(String(row.id), "Rename", String(row.text))) },
          { label: "Delete", value: (row) => form(button(String(row.id), "Remove", "")) },
        ],
      }),
    ],
  })(ctx);`,
      `import { text } from "@apet97/clockify-addon-sdk/define";
import { form, hidden, table } from "@apet97/clockify-addon-sdk/ui/blocks";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import { page } from "../generated/pages.js";
${sql}`,
    ),
    "src/handlers/components.board.actions.write.ts": handlerFile(
      "Action",
      "components.board.actions.write",
      `const { text } = ctx.body as { text: string[] };
  await ctx.db!.run(
    sql("INSERT INTO notes (workspace_id, id, user_id, text) VALUES (?, ?, ?, ?)", [
      ctx.workspaceId, crypto.randomUUID(), ctx.userId, text[0]!,
    ]),
  );
  return { message: "Saved." };`,
      sql,
    ),
    "src/handlers/components.board.actions.rename.ts": change(
      "rename",
      `UPDATE notes SET text = ? WHERE workspace_id = ? AND id = ?${condition}`,
      `text[0]!, ctx.workspaceId, note![0]!${person}`,
    ),
    "src/handlers/components.board.actions.remove.ts": change(
      "remove",
      `DELETE FROM notes WHERE workspace_id = ? AND id = ?${condition}`,
      `ctx.workspaceId, note![0]!${person}`,
    ),
  };
};

it(
  "sends the forms of the owner's page as a plain member when the spec does not declare the fields",
  async () => {
    const open = await ready(board, write(boardHandlers(false)));
    expect(open.found("actions.access")).toMatchObject({
      status: "fail",
      message: expect.stringMatching(
        /Actions: POST \/actions\/rename \(a row of notes\), POST \/actions\/remove \(a row of notes\)\.$/,
      ),
    });
    const own = await ready(board, write(boardHandlers(true)));
    expect(own.found("actions.access")).toMatchObject({ status: "pass" });
  },
  readinessTimeoutMs,
);
