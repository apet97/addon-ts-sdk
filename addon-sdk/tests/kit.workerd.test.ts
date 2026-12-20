import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { afterAll, expect, it } from "vitest";
import { action, defineAddon, json } from "../src/define";
import { REQUEST_BUDGET_TABLE_SQL, sqlRequestBudget } from "../src/define/shared-budget";
import { createD1Database, sql } from "../src/stores/d1";
import {
  expectCleanupObserved,
  expectIsolated,
  expectStaleWritesRefused,
  threeInstallations,
} from "./kit-isolation";

const mf = new Miniflare(
  convertV4MiniflareOptions({
    modules: true,
    script: 'export default { fetch() { return new Response("ok"); } }',
    d1Databases: {
      DB: "clockify-kit-test",
      ISOLATION: "clockify-kit-isolation",
      CLEANUP: "clockify-kit-cleanup",
      STALE: "clockify-kit-stale",
      BUDGET: "clockify-kit-budget",
    },
  }),
);
afterAll(() => mf.dispose());

it(
  "keeps installation storage, migrations and the uninstall sweep on D1",
  { timeout: 30_000 },
  async () => {
    const db = createD1Database(await mf.getD1Database("DB"));
    const addon = defineAddon({
      key: "kit-d1",
      name: "Kit on D1",
      baseUrl: "https://kit.example",
      runtime: "worker",
      store: "d1",
      migrations: [
        {
          version: 1,
          statements: ["CREATE TABLE app_marks (workspace_id TEXT NOT NULL, mark TEXT NOT NULL)"],
        },
      ],
      installMigrations: [{ version: 1, run: (ctx) => ctx.storage.put("meta", "v", 1) }],
      actions: {
        mark: action({
          async handler(ctx) {
            await ctx.db!.run(sql("INSERT INTO app_marks VALUES (?, ?)", [ctx.workspaceId, "x"]));
            const written = await ctx.storage.put("marks", "x", { at: 1 }, { expectedRevision: 0 });
            return json({ written, listed: await ctx.storage.list("marks") });
          },
        }),
      },
    });
    const { manifest } = await addon.compile();
    const late: { app?: Awaited<ReturnType<typeof addon.instantiate>> } = {};
    const emulator = emulateAddon({
      manifest,
      handler: (request) => late.app!.fetchHandler(request),
    });
    const app = (late.app = await addon.instantiate({
      parentOrigin: "https://app.clockify.me",
      publicKey: emulator.publicKeyPem,
      fetch: emulator.fetch,
      db,
    }));
    const ids = { workspaceId: emulator.workspaceId, addonId: emulator.addonId };
    try {
      expect((await emulator.sendLifecycle("INSTALLED")).status).toBe(204);
      const response = await emulator.sendFromComponent("/actions/mark", { method: "POST" });
      expect(await response.json()).toEqual({
        written: { ok: true, revision: 1 },
        listed: { items: [{ key: "x", value: { at: 1 }, revision: 1 }] },
      });
      expect(await app.residualData(ids)).toMatchObject({
        clockify_installations: 1,
        clockify_addon_data: 2,
        clockify_addon_versions: 1,
        app_marks: 1,
      });
      expect((await emulator.sendLifecycle("DELETED")).status).toBe(204);
      expect(await app.residualData(ids)).toEqual({});
      expect(app.metrics().uninstalledRows).toBeGreaterThan(0);
    } finally {
      await app.shutdown();
      await emulator.close();
    }
  },
);

it(
  "keeps each installation's rows, progress, settings and failed webhooks to itself on D1",
  { timeout: 60_000 },
  async () => {
    await expectIsolated(
      await threeInstallations(createD1Database(await mf.getD1Database("ISOLATION"))),
    );
  },
);

it("refuses a stale handler's writes after a reinstall on D1", { timeout: 60_000 }, async () => {
  await expectStaleWritesRefused(
    await threeInstallations(createD1Database(await mf.getD1Database("STALE"))),
  );
});

it("refuses a stale handler's writes after a reinstall on D1", { timeout: 60_000 }, async () => {
  await expectStaleWritesRefused(
    await threeInstallations(createD1Database(await mf.getD1Database("STALE"))),
  );
});

it(
  "purges child tables first and reports rows tied to the workspace by any column on D1",
  { timeout: 60_000 },
  async () => {
    await expectCleanupObserved(
      await threeInstallations(createD1Database(await mf.getD1Database("CLEANUP"))),
    );
  },
);

it("gives one request slot to one of two budgets sharing a D1 database", async () => {
  const binding = await mf.getD1Database("BUDGET");
  const [a, b] = [createD1Database(binding), createD1Database(binding)];
  await a.run(sql(REQUEST_BUDGET_TABLE_SQL));
  const now = () => 1_000;
  const takes = await Promise.all(
    Array.from({ length: 10 }, (_, index) =>
      sqlRequestBudget(index % 2 ? a : b, now).take("w", 50),
    ),
  );
  expect(takes.filter((wait) => wait === 0)).toHaveLength(1);
  expect(takes.filter((wait) => wait === 50)).toHaveLength(9);
  expect(await sqlRequestBudget(a, () => 1_050).take("w", 50)).toBe(0);
});
