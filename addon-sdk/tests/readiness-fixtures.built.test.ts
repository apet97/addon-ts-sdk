import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { checkAddonReadiness } from "../../create-clockify-addon/src/index.mjs";
import { auditHandler, auditPage, project, ready, readinessTimeoutMs } from "./readiness-projects";

type At = (name: string) => string;

const installed = "src/handlers/lifecycle.installed.ts";
const handler = (body: string, imports = "") =>
  `${imports}import type { LifecycleHandler } from "../generated/handlers.js";

const handler: LifecycleHandler<"lifecycle.installed"> = async (ctx) => {
  ${body}
};
export default handler;
`;
const withNotes = {
  ...project,
  migrations: [
    {
      version: 1,
      statements: [
        "CREATE TABLE notes (workspace_id TEXT NOT NULL PRIMARY KEY, note TEXT NOT NULL)",
      ],
    },
  ],
};

/**
 * Deliberately broken add-ons. Each one breaks one Marketplace rule and must fail readiness on the check that
 * enforces it, with a message that names the problem.
 */
const broken: readonly {
  readonly name: string;
  readonly spec: object;
  readonly change: (at: At) => Promise<void>;
  readonly check: string;
  readonly message: string;
}[] = [
  {
    name: "calls an operation its spec does not declare",
    spec: project,
    change: (at) =>
      writeFile(at(auditPage), auditHandler("await (ctx.clockify as any).projects.list({});")),
    check: "scopes",
    message:
      "E_CALL_UNDECLARED components.audit calls projects.list at src/handlers/components.audit.ts:7",
  },
  {
    name: "requests a scope that no code uses",
    spec: {
      ...project,
      components: { audit: { type: "sidebar", uses: ["workspaces.get", "projects.list"] } },
    },
    change: async () => {},
    check: "scopes",
    message:
      "E_SCOPE_UNUSED The manifest requests PROJECT_READ, but no handler calls an operation that needs it.",
  },
  {
    name: "fails its installation",
    spec: project,
    change: (at) => writeFile(at(installed), handler('throw new Error("No database.");')),
    check: "lifecycle.installed",
    message: "The installation failed: INSTALLED (500).",
  },
  {
    name: "logs the installation payload with its token",
    spec: project,
    change: (at) => writeFile(at(installed), handler("console.info(JSON.stringify(ctx.payload));")),
    check: "logs.redacted",
    message: "A token or key appears in log output.",
  },
  {
    // The kit deletes every workspace_id row before the removal handler runs. This handler writes one back:
    // it keeps a "removed" note instead of deleting the workspace's data.
    name: "keeps the workspace's rows after removal",
    spec: withNotes,
    change: (at) =>
      writeFile(
        at("src/handlers/lifecycle.deleted.ts"),
        `import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import type { LifecycleHandler } from "../generated/handlers.js";

const handler: LifecycleHandler<"lifecycle.deleted"> = async (ctx) => {
  await ctx.db!.run(
    sql(
      "INSERT INTO notes (workspace_id, note) VALUES (?, ?) ON CONFLICT (workspace_id) DO UPDATE SET note = excluded.note",
      [ctx.workspaceId, "removed"],
    ),
  );
};
export default handler;
`,
      ),
    check: "lifecycle.cleanup",
    message: "Removal left the workspace's rows in notes (1 rows).",
  },
  {
    // The red-team plant: a table keyed by ws instead of workspace_id, which the kit cannot purge,
    // and no deletion of it on removal. The spec does not say the table holds workspace data.
    name: "keeps rows in a table keyed by another column after removal",
    spec: {
      ...project,
      migrations: [
        {
          version: 1,
          statements: ["CREATE TABLE ledger (ws TEXT NOT NULL, note TEXT NOT NULL)"],
        },
      ],
    },
    change: (at) =>
      writeFile(
        at(installed),
        handler(
          'await ctx.db!.run(sql("INSERT INTO ledger (ws, note) VALUES (?, ?)", [ctx.workspaceId, "installed"]));',
          'import { sql } from "@apet97/clockify-addon-sdk/stores/sql";\n',
        ),
      ),
    check: "lifecycle.cleanup",
    message: "Removal left the workspace's rows in ledger (1 rows).",
  },
  {
    name: "renders its page slowly",
    spec: project,
    change: (at) =>
      writeFile(
        at(auditPage),
        auditHandler("await new Promise((done) => setTimeout(done, 2_500));"),
      ),
    check: "performance",
    message:
      "These requests took longer than the local budget of 2000 ms. Move slow work to a job: GET /components/audit",
  },
  {
    name: "hard-codes a Clockify host",
    spec: project,
    change: async (at) =>
      writeFile(
        at(auditPage),
        `export const api = "https://api.clockify.me/api";\n${await readFile(at(auditPage), "utf8")}`,
      ),
    check: "source.hosts",
    message:
      "Use the API URLs from the token claims. Fixed Clockify hosts in src/handlers/components.audit.ts:1.",
  },
];

describe("deliberately broken add-ons", () => {
  for (const fixture of broken)
    it(
      `fails one that ${fixture.name}`,
      async () => {
        const { report, found } = await ready(fixture.spec, fixture.change);
        expect(report.ready).toBe(false);
        const check = found(fixture.check);
        expect(check?.status).toBe("fail");
        expect(check?.message).toContain(fixture.message);
        expect(check?.guidance).toMatch(/^https:\/\/dev-docs\.marketplace\.cake\.com\/|^local /);
      },
      readinessTimeoutMs,
    );

  it(
    "passes the cleanup check when the add-on deletes its rows on removal",
    async () => {
      const { found } = await ready(withNotes, async (at) => {
        await writeFile(
          at(installed),
          handler(
            'await ctx.db!.run(sql("INSERT INTO notes (workspace_id, note) VALUES (?, ?)", [ctx.workspaceId, "installed"]));',
            'import { sql } from "@apet97/clockify-addon-sdk/stores/sql";\n',
          ),
        );
        await writeFile(
          at("src/handlers/lifecycle.deleted.ts"),
          `import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import type { LifecycleHandler } from "../generated/handlers.js";

const handler: LifecycleHandler<"lifecycle.deleted"> = async (ctx) => {
  await ctx.db!.run(sql("DELETE FROM notes WHERE workspace_id = ?", [ctx.workspaceId]));
};
export default handler;
`,
        );
      });
      expect(found("lifecycle.cleanup")?.status).toBe("pass");
    },
    readinessTimeoutMs,
  );
});

it(
  "passes the full-feature example",
  async () => {
    const report = await checkAddonReadiness({
      directory: resolve(import.meta.dirname, "../../examples/time-ledger"),
      audit: false,
    });
    expect(report.checks.filter(({ status }) => status === "fail")).toEqual([]);
    expect(report.ready).toBe(true);
    expect(Object.fromEntries(report.checks.map(({ id, status }) => [id, status]))).toMatchObject({
      scopes: "pass",
      "tokens.stored": "pass",
      // ledger_backfilled holds rows only while a backfill runs, so no removal of one can be seen here.
      "lifecycle.cleanup": "warn",
      performance: "pass",
    });
  },
  readinessTimeoutMs,
);
