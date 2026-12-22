import { expect, it } from "vitest";
import { readyNotes } from "./readiness-notes";
import { readinessTimeoutMs } from "./readiness-projects";

const own = " WHERE workspace_id = ? ORDER BY client_name";

it(
  "fails an add-on that shows, sends or deletes the rows of another workspace",
  async () => {
    const [right, page, mail, removal, key] = await Promise.all([
      readyNotes(),
      // The page of the panel and the job read the same rows. Each mistake is in one of them.
      readyNotes([
        `${own}",\n    params: [ctx.workspaceId],\n  });\n  return defineComponent`,
        ' ORDER BY client_name",\n    params: [],\n  });\n  return defineComponent',
      ]),
      readyNotes([
        `${own}",\n    params: [ctx.workspaceId],\n  });\n  if (!rows`,
        ' ORDER BY client_name",\n    params: [],\n  });\n  if (!rows',
      ]),
      readyNotes([
        '"lifecycle.deleted"> = async (ctx) => {',
        '"lifecycle.deleted"> = async (ctx) => {\n  await ctx.db.run({ sql: "DELETE FROM notes", params: [] });',
      ]),
      readyNotes([
        '  return { message: "Added." };',
        `  await ctx.db.run({
    sql: "INSERT INTO last_note (name, workspace_id, text) VALUES ('last', ?, ?)",
    params: [ctx.workspaceId, ctx.body.text],
  });
  return { message: "Added." };`,
      ]),
    ]);
    expect(right.report.checks.filter(({ status }) => status === "fail")).toEqual([]);
    expect(right.found("workspaces.apart")?.status).toBe("pass");
    const failed = (text: string) => ({ status: "fail", message: expect.stringContaining(text) });
    expect(page.found("workspaces.apart")).toMatchObject(
      failed("that uses the same database: GET /components/panel."),
    );
    expect(mail.found("workspaces.apart")).toMatchObject(
      failed("These messages hold records of two workspaces: POST /messages."),
    );
    expect(removal.found("workspaces.apart")).toMatchObject(
      failed("deleted rows of another one in notes."),
    );
    expect(key.found("workspaces.apart")).toMatchObject(
      failed("does not hold the workspace: POST /actions/add (500)."),
    );
  },
  readinessTimeoutMs,
);
